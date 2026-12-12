/// Accept direct playback PCMs with a single hardware substream so another client cannot mix in.
pub(super) fn exclusive_pcm(id: &str) -> bool {
    supports_exclusive(id, |path| std::fs::read_to_string(path).ok())
}

/// Resolve only direct ALSA playback devices and inspect their hardware substream count.
fn supports_exclusive(id: &str, info_for: impl FnOnce(String) -> Option<String>) -> bool {
    let Some((card, device)) = id
        .strip_prefix("alsa:hw:CARD=")
        .and_then(|v| v.split_once(",DEV="))
    else {
        return false;
    };
    if card.is_empty()
        || !card
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        return false;
    }
    let Ok(device) = device.parse::<u32>() else {
        return false;
    };
    let card = if card.bytes().all(|c| c.is_ascii_digit()) {
        format!("card{card}")
    } else {
        card.to_owned()
    };
    info_for(format!("/proc/asound/{card}/pcm{device}p/info")).is_some_and(|info| {
        info.lines().any(|line| {
            line.split_once(':')
                .is_some_and(|(k, v)| k == "subdevices_count" && v.trim() == "1")
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_pcm_must_offer_one_playback_substream() {
        let id = "alsa:hw:CARD=2,DEV=3";
        assert!(supports_exclusive(id, |path| {
            assert_eq!(path, "/proc/asound/card2/pcm3p/info");
            Some("subdevices_count: 1\nsubdevices_avail: 0".into())
        }));
        assert!(!supports_exclusive(id, |_| Some(
            "subdevices_count: 2".into()
        )));
        assert!(!supports_exclusive(id, |_| None));
    }

    #[test]
    fn shared_and_malformed_devices_are_rejected_before_probing() {
        for id in [
            "alsa:default",
            "alsa:dmix:CARD=0,DEV=0",
            "alsa:hw:CARD=../x,DEV=0",
        ] {
            assert!(!supports_exclusive(id, |_| panic!(
                "unexpected hardware probe"
            )));
        }
    }
}
