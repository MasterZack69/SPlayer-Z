use super::*;

/// 设备显示名：cpal 0.18 起 `Device::name()` 并入 `description().name()`。
/// 可能重复、可被用户改名，只用于展示和旧配置回退匹配
fn persisted_device_name(device: &cpal::Device) -> Option<String> {
    device.description().ok().map(|desc| desc.name().to_owned())
}

/// Stable Linux endpoint ID, independent of its display name.
pub(super) fn device_id_string(device: &cpal::Device) -> Option<String> {
    device.id().ok().map(|id| id.to_string())
}

/// cpal 的 PipeWire 后端会合成「跟随系统默认」的哨兵设备，它们不对应真实节点，
/// 选择系统默认时由 `open_device(None)` 取用，不应混进给用户挑选的设备列表
fn is_synthetic_default_device(name: &str) -> bool {
    matches!(name, "default_output" | "default_sink")
}

/// 按选择器查找输出设备，优先按稳定 ID 匹配，失败后回退到显示名。
///
/// 回退是为 1.0.0 及更早版本存下的显示名配置准备的：命中后由 JS 侧改写成 ID。
/// 显示名可能重复，回退路径取首个匹配，因此仅用于迁移，不作为长期身份。
fn find_device(host: &cpal::Host, selector: &str) -> Option<cpal::Device> {
    if let Ok(parsed) = selector.parse::<cpal::DeviceId>() {
        return host.device_by_id(&parsed);
    }
    host.output_devices()
        .ok()?
        .find(|device| persisted_device_name(device).as_deref() == Some(selector))
}

use super::exclusive::exclusive_pcm;

/// 枚举所有输出设备，返回 `(id, name, is_default)` 列表
/// 纯查询，不涉及流状态，调用方任意线程都能用
pub fn list_output_devices() -> Vec<(String, String, bool)> {
    (|| -> Result<_> {
        let host = cpal::default_host();
        let default_id = host
            .default_output_device()
            .and_then(|device| device_id_string(&device));
        let list = host
            .output_devices()
            .map(|devices| {
                devices
                    .filter_map(|device| {
                        let name = persisted_device_name(&device)?;
                        if is_synthetic_default_device(&name) {
                            return None;
                        }
                        let id = device_id_string(&device)?;
                        let is_default = default_id.as_deref() == Some(id.as_str());
                        Some((id, name, is_default))
                    })
                    .collect()
            })
            .unwrap_or_default();
        debug!(
            default_id = default_id.as_deref().unwrap_or("-"),
            devices = ?list,
            "枚举音频输出设备"
        );
        let mut list: Vec<_> = list;
        if let Ok(alsa) = cpal::host_from_id(cpal::HostId::Alsa) {
            if let Ok(devices) = alsa.devices() {
                for device in devices {
                    if let Some(id) = device_id_string(&device) {
                        if exclusive_pcm(&id) {
                            let name = persisted_device_name(&device).unwrap_or_else(|| id.clone());
                            list.push((format!("exclusive:{id}"), name, false));
                        }
                    }
                }
            }
        }
        Ok(list)
    })()
    .unwrap_or_default()
}

/// 取系统默认输出设备名
pub fn default_device_name() -> Option<String> {
    (|| -> Result<_> {
        let name = cpal::default_host()
            .default_output_device()
            .and_then(|device| persisted_device_name(&device));
        Ok(name)
    })()
    .unwrap_or_default()
}

/// 取系统默认输出设备稳定 ID，供主进程做切换检测（显示名可重复、可被改名）
pub fn default_device_id() -> Option<String> {
    (|| -> Result<_> {
        let id = cpal::default_host()
            .default_output_device()
            .and_then(|device| device_id_string(&device));
        Ok(id)
    })()
    .unwrap_or_default()
}

/// Choose the source rate while preserving the backend's default format and channel preferences.
/// @param ranges - Supported output formats in device enumeration order.
/// @param default - Backend default, or None to derive the ALSA default from the same probe.
/// @param rate - Source sample rate, when known.
/// @returns The preferred supported configuration or None for an empty ALSA device.
fn select_config(
    ranges: &[cpal::SupportedStreamConfigRange],
    default: Option<SupportedStreamConfig>,
    rate: Option<u32>,
) -> Option<SupportedStreamConfig> {
    let default = match default {
        Some(config) => config,
        None => {
            // CPAL's ALSA default uses the last highest-ranked range and prefers standard rates.
            let best = ranges
                .iter()
                .copied()
                .max_by(cpal::SupportedStreamConfigRange::cmp_default_heuristics)?;
            best.try_with_standard_sample_rate()
                .unwrap_or_else(|| best.with_max_sample_rate())
        }
    };
    let Some(rate) = rate.filter(|&rate| rate != default.sample_rate()) else {
        return Some(default);
    };
    let preferred = ranges
        .iter()
        .filter_map(|range| range.try_with_sample_rate(rate))
        .min_by_key(|config| {
            (
                config.sample_format() != default.sample_format(),
                config.channels() != default.channels(),
            )
        });
    Some(preferred.unwrap_or(default))
}

/// Resolve the selected Linux endpoint and negotiate its output format.
/// @param device_id - Saved endpoint ID, or None for the desktop default.
/// @param requested_sample_rate - Source rate to prefer when supported.
/// @returns The openable device and selected configuration.
pub(super) fn open_device(
    device_id: Option<&str>,
    requested_sample_rate: Option<u32>,
) -> Result<(cpal::Device, SupportedStreamConfig)> {
    let (host, device_id) = match device_id.and_then(|id| id.strip_prefix("exclusive:")) {
        Some(id) if exclusive_pcm(id) => (cpal::host_from_id(cpal::HostId::Alsa)?, Some(id)),
        Some(_) => anyhow::bail!("Select an ALSA hardware output for exclusive playback"),
        None => (cpal::default_host(), device_id),
    };
    info!(backend = ?host.id(), requested_sample_rate, "Negotiating audio output format");
    let device = match device_id {
        Some(selector) => {
            find_device(&host, selector).with_context(|| format!("输出设备 '{selector}' 不存在"))?
        }
        None => {
            let default = host.default_output_device().context("没有可用的输出设备")?;
            let default_id = device_id_string(&default).context("读取默认输出设备 ID 失败")?;
            find_device(&host, &default_id).context("解析默认输出设备端点失败")?
        }
    };
    // ALSA's default_output_config opens the PCM and enumerates all formats itself.
    let default = if host.id() == cpal::HostId::Alsa {
        None
    } else {
        let config = device
            .default_output_config()
            .context("Failed to read the output format")?;
        if requested_sample_rate.is_none_or(|rate| rate == config.sample_rate()) {
            return Ok((device, config));
        }
        Some(config)
    };
    let ranges = match device.supported_output_configs() {
        Ok(configs) => configs.collect::<Vec<_>>(),
        Err(_) if default.is_some() => Vec::new(),
        Err(error) => return Err(error).context("Failed to read ALSA output formats"),
    };
    let config = select_config(&ranges, default, requested_sample_rate)
        .context("No supported audio output formats")?;
    Ok((device, config))
}

#[cfg(test)]
#[path = "tests/device.rs"]
mod tests;
