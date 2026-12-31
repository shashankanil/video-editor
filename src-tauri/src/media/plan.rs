//! What a film shows at a moment. The Mac's exporter and `look` draw from this. The ffmpeg exporter
//! writes the same sums as text, and `ui/player.js` has them too; tests hold the three together.

use crate::store::{Asset, Clip, Color, Film, JoinKind, Kind};

/// One picture to draw, from the bottom up, on black.
#[derive(Clone, Debug, PartialEq)]
pub struct Shown {
    /// Which clip or layer it belongs to, so a reader can be kept for each.
    pub of: String,
    pub asset: String,
    /// Time in the file.
    pub at: f64,
    /// Where all of the picture goes, in pixels from the top left: x, y, width, height. It may reach outside.
    pub place: [f64; 4],
    /// The part of the frame it may cover.
    pub within: [f64; 4],
    pub opacity: f64,
    /// Clips have black around them, which fades with them. Layers have nothing.
    pub backed: bool,
    pub color: Option<Color>,
}

pub fn ease(p: f64) -> f64 { let p = p.clamp(0.0, 1.0); p * p * (3.0 - 2.0 * p) }

/// Fit a picture into a box, filling it or whole, then zoom in on a point.
pub fn fit(w: f64, h: f64, into: [f64; 4], fill: bool, zoom: f64, x: f64, y: f64) -> [f64; 4] {
    let [left, top, bw, bh] = into;
    let scale = if fill { (bw / w).max(bh / h) } else { (bw / w).min(bh / h) } * zoom;
    let (w, h) = (w * scale, h * scale);
    // What doesn't fit is moved by the focus; what is smaller sits in the middle.
    let spot = |room: f64, share: f64| room * if room < 0.0 { share } else { 0.5 };
    [left + spot(bw - w, x), top + spot(bh - h, y), w, h]
}

/// How long the join into a clip lasts, which can't be longer than the clips it joins.
pub fn join(film: &Film, index: usize) -> Option<(JoinKind, f64)> {
    let clip = film.clips.get(index)?;
    let j = clip.join?;
    let mut most = clip.length();
    // Half of a dip to black is in the clip before.
    if j.kind == JoinKind::Black && index > 0 { most = 2.0 * most.min(film.clips[index - 1].length()); }
    Some((j.kind, j.seconds.min(most)))
}

/// Zoom, x and y, some way through a clip.
pub fn view(clip: &Clip, share: f64) -> (f64, f64, f64) {
    let (x, y) = clip.at.unwrap_or((clip.focus, clip.focus));
    let Some(to) = clip.to else { return (clip.zoom, x, y) };
    let p = ease(share);
    (clip.zoom + (to.zoom - clip.zoom) * p, x + (to.x - x) * p, y + (to.y - y) * p)
}

/// How much of a clip shows `into` seconds after its start.
pub fn opacity(film: &Film, index: usize, into: f64) -> f64 {
    let (clip, mut all) = (&film.clips[index], 1.0_f64);
    match join(film, index) {
        Some((JoinKind::Dissolve, s)) => all = all.min(into / s),
        Some((JoinKind::Black, s)) => all = all.min(into / if index == 0 { s } else { s / 2.0 }),
        None => {}
    }
    let left = clip.length() - into;
    if let Some((JoinKind::Black, s)) = join(film, index + 1) { all = all.min(left / (s / 2.0)); }
    if clip.fade_out > 0.0 { all = all.min(left / clip.fade_out.min(clip.length())); }
    all.clamp(0.0, 1.0)
}

/// Everything to draw at a film time, for a frame of this size.
pub fn shown(film: &Film, assets: &[Asset], time: f64, width: f64, height: f64) -> Vec<Shown> {
    let size = |id: &str| assets.iter().find(|a| a.id == id).map(|a| (a.width.max(1) as f64, a.height.max(1) as f64, a.kind, a.duration));
    let frame = [0.0, 0.0, width, height];
    let mut out = vec![];
    let Some((index, _)) = film.at(time) else { return out };
    let from: f64 = film.clips[..index].iter().map(Clip::length).sum();
    let into = (time - from).max(0.0);
    let mut clip = |index: usize, into: f64, opacity: f64| {
        let c = &film.clips[index];
        let Some((w, h, kind, last)) = size(&c.asset) else { return };
        let (zoom, x, y) = view(c, into / c.length());
        // A dissolve runs on past the clip's end, for as long as the file has pictures.
        let at = if kind == Kind::Image { 0.0 } else { (c.start + into * c.speed).min(last) };
        out.push(Shown { of: c.id.clone(), asset: c.asset.clone(), at, place: fit(w, h, frame, c.fill, zoom, x, y), within: frame, opacity, backed: true, color: c.color });
    };
    if let Some((JoinKind::Dissolve, s)) = join(film, index) && index > 0 && into < s { clip(index - 1, film.clips[index - 1].length() + into, 1.0); }
    clip(index, into, opacity(film, index, into));
    for l in film.layers.iter().filter(|l| time >= l.at && time < l.at + l.duration) {
        let Some((w, h, kind, last)) = size(&l.asset) else { continue };
        let into = time - l.at;
        let shown = if l.fade > 0.0 { (into / l.fade).min((l.duration - into) / l.fade).clamp(0.0, 1.0) } else { 1.0 };
        let within = [(l.x - l.width / 2.0) * width, (l.y - l.height / 2.0) * height, l.width * width, l.height * height];
        let at = if kind == Kind::Image { 0.0 } else { (l.start + into).min(last) };
        out.push(Shown { of: l.id.clone(), asset: l.asset.clone(), at, place: fit(w, h, within, true, 1.0, 0.5, 0.5), within, opacity: shown * l.opacity, backed: false, color: None });
    }
    out
}

/// A table of what each colour becomes, 33 steps a side, red moving fastest.
pub fn table(color: &Color) -> Vec<[f32; 3]> {
    let n = |i: usize| i as f64 / 32.0;
    (0..33 * 33 * 33).map(|i| color.grade([n(i % 33), n(i / 33 % 33), n(i / 1089)]).map(|c| c as f32)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::{Join, Layer, View};

    fn film() -> (Film, Vec<Asset>) {
        let asset = |id: &str, width, height| Asset { id: id.into(), name: id.into(), path: id.into(), kind: Kind::Video, duration: 10.0, width, height, fps: 30.0, note: String::new(), tags: vec![], version: 0 };
        (Film { id: "f".into(), name: "f".into(), width: 1920, height: 1080, clips: vec![Clip::new("a", 0.0, 4.0), Clip::new("b", 1.0, 5.0)], overlays: vec![], sounds: vec![], layers: vec![] }, vec![asset("a", 1920, 1080), asset("b", 1080, 1080)])
    }

    #[test]
    fn joins_keep_film_times() {
        let (mut f, a) = film();
        f.clips[1].join = Some(Join { kind: JoinKind::Dissolve, seconds: 1.0 });
        let two = shown(&f, &a, 4.5, 1920.0, 1080.0);
        assert_eq!(two.iter().map(|s| (s.asset.as_str(), s.at, s.opacity)).collect::<Vec<_>>(), [("a", 4.5, 1.0), ("b", 1.5, 0.5)]);
        assert_eq!(shown(&f, &a, 5.0, 1920.0, 1080.0).len(), 1);
        f.clips[1].join = Some(Join { kind: JoinKind::Black, seconds: 1.0 });
        let dark = |t| shown(&f, &a, t, 1920.0, 1080.0)[0].opacity;
        assert_eq!([3.0, 3.75, 4.0, 4.25, 4.5].map(dark), [1.0, 0.5, 0.0, 0.5, 1.0]);
    }

    /// `ui/plan.js` has to do the same sums. This runs it with Node, over a film that uses everything.
    #[test]
    fn the_window_shows_the_same() {
        let (mut f, a) = film();
        let mut push = |clip: Clip| f.clips.push(clip);
        push(Clip { join: Some(Join { kind: JoinKind::Dissolve, seconds: 1.5 }), speed: 2.0, zoom: 1.5, at: Some((0.2, 0.9)), to: Some(View { zoom: 3.0, x: 0.7, y: 0.1 }), ..Clip::new("a", 2.0, 8.0) });
        push(Clip { join: Some(Join { kind: JoinKind::Black, seconds: 9.0 }), fill: false, focus: 0.3, fade_out: 0.5, color: Some(Color { brightness: 1.1, contrast: 1.0, saturation: 0.5, warmth: -0.4 }), ..Clip::new("b", 0.0, 2.0) });
        f.layers.push(Layer { id: "l".into(), asset: "b".into(), at: 3.0, duration: 8.0, start: 4.0, x: 0.8, y: 0.7, width: 0.3, height: 0.2, opacity: 0.9, fade: 0.5, volume: 0.0 });
        let times: Vec<f64> = (0..=140).map(|n| n as f64 * 0.093).collect();
        let script = r#"import(process.argv[1]).then(({ shown }) => { const { film, assets, times } = JSON.parse(process.argv[2]); console.log(JSON.stringify(times.map((t) => shown(film, (id) => assets.find((a) => a.id === id), t)))) })"#;
        let out = std::process::Command::new("node").args(["-e", script, concat!(env!("CARGO_MANIFEST_DIR"), "/../ui/plan.js"), &serde_json::json!({"film": f, "assets": a, "times": times}).to_string()]).output().expect("this test needs Node");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let there: Vec<Vec<serde_json::Value>> = serde_json::from_slice(&out.stdout).unwrap();
        let mut most = 0;
        for (t, there) in times.iter().zip(there) {
            let here = shown(&f, &a, *t, 1920.0, 1080.0);
            most = most.max(here.len());
            assert_eq!(here.len(), there.len(), "at {t}");
            for (h, j) in here.iter().zip(there) {
                assert_eq!((h.of.as_str(), h.backed, h.color), (j["of"].as_str().unwrap(), j["backed"] == true, serde_json::from_value(j["color"].clone()).unwrap()), "at {t}");
                let near = |x: f64, y: &serde_json::Value| (x - y.as_f64().unwrap()).abs() < 1e-6;
                assert!(near(h.at, &j["at"]) && near(h.opacity, &j["opacity"]) && (0..4).all(|i| near(h.place[i], &j["place"][i]) && near(h.within[i], &j["within"][i])), "at {t}: {h:?} is not {j}");
            }
        }
        assert_eq!(most, 3);
    }

    #[test]
    fn pictures_are_placed() {
        let (mut f, a) = film();
        // The square one fills the frame, and loses its top and bottom equally.
        assert_eq!(shown(&f, &a, 5.0, 1920.0, 1080.0)[0].place, [0.0, -420.0, 1920.0, 1920.0]);
        f.clips[0].to = Some(View { zoom: 2.0, x: 1.0, y: 0.0 });
        assert_eq!(shown(&f, &a, 3.9999999, 1920.0, 1080.0)[0].place.map(f64::round), [-1920.0, 0.0, 3840.0, 2160.0]);
        f.layers.push(Layer { id: "l".into(), asset: "b".into(), at: 1.0, duration: 2.0, start: 3.0, x: 0.8, y: 0.8, width: 0.25, height: 0.25, opacity: 0.5, fade: 0.0, volume: 0.0 });
        let small = &shown(&f, &a, 2.0, 1920.0, 1080.0)[1];
        assert_eq!((small.at, small.opacity, small.within), (4.0, 0.5, [1296.0, 729.0, 480.0, 270.0]));
        assert_eq!(small.place, [1296.0, 624.0, 480.0, 480.0]);
    }
}
