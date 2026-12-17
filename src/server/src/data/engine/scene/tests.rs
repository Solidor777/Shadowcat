use super::*;

fn bare_scene() -> SceneEngine {
    SceneEngine {
        grid: Grid {
            kind: "square".to_string(),
            size: 50.0,
            distance: None,
            opacity: None,
        },
        background: None,
        bounds: None,
        padding: None,
        snap_to_grid: None,
        vision: None,
        lighting: None,
        combat: None,
        levels: Vec::new(),
        background_audio: Vec::new(),
        walls_visible: None,
        background_offset: None,
        background_scale: None,
    }
}

#[test]
fn scene_engine_round_trips_with_no_background_audio() {
    let scene = bare_scene();
    let v = serde_json::to_value(&scene).unwrap();
    let back: SceneEngine = serde_json::from_value(v).unwrap();
    assert_eq!(back, scene);
}

#[test]
fn scene_engine_round_trips_a_background_audio_list() {
    let mut scene = bare_scene();
    scene.background_audio = vec![
        BackgroundAudioItem::Sound {
            asset: uuid::Uuid::new_v4(),
            gain: 0.4,
        },
        BackgroundAudioItem::Playlist {
            playlist: uuid::Uuid::new_v4(),
            gain: 0.6,
        },
    ];
    let v = serde_json::to_value(&scene).unwrap();
    assert_eq!(v["backgroundAudio"][0]["kind"], "sound");
    assert_eq!(v["backgroundAudio"][1]["kind"], "playlist");
    let back: SceneEngine = serde_json::from_value(v).unwrap();
    assert_eq!(back, scene);
}

#[test]
fn a_scene_body_with_an_ambience_field_does_not_parse() {
    let mut v = serde_json::to_value(bare_scene()).unwrap();
    v["ambience"] = serde_json::json!({ "playlist": uuid::Uuid::new_v4(), "gain": 0.5 });
    assert!(serde_json::from_value::<SceneEngine>(v).is_err());
}

#[test]
fn scene_engine_rejects_a_nonfinite_background_audio_gain() {
    let mut scene = bare_scene();
    scene.background_audio = vec![
        BackgroundAudioItem::Sound {
            asset: uuid::Uuid::new_v4(),
            gain: 0.5,
        },
        BackgroundAudioItem::Playlist {
            playlist: uuid::Uuid::new_v4(),
            gain: f64::NAN,
        },
    ];
    assert!(scene.validate().is_err());
}

#[test]
fn scene_engine_round_trips_a_padding() {
    let mut scene = bare_scene();
    scene.padding = Some(3.0);
    let v = serde_json::to_value(&scene).unwrap();
    assert_eq!(v["padding"], serde_json::json!(3.0));
    let back: SceneEngine = serde_json::from_value(v).unwrap();
    assert_eq!(back, scene);
}

#[test]
fn scene_engine_admits_padding_from_zero_to_the_cap_inclusive() {
    // Discrimination: fails if either end of the range is exclusive.
    for ok in [0.0, 1.5, MAX_SCENE_PADDING_CELLS] {
        let mut scene = bare_scene();
        scene.padding = Some(ok);
        assert!(scene.validate().is_ok(), "{ok} must be admitted");
    }
}

#[test]
fn scene_engine_rejects_padding_outside_the_range_instead_of_clamping() {
    // Discrimination: fails if an over-cap, negative or non-finite margin is accepted or clamped.
    for bad in [-0.5, MAX_SCENE_PADDING_CELLS + 0.5, f64::NAN, f64::INFINITY] {
        let mut scene = bare_scene();
        scene.padding = Some(bad);
        assert!(scene.validate().is_err(), "{bad} must be rejected");
    }
}

#[test]
fn scene_engine_round_trips_the_grid_opacity_and_background_placement() {
    let mut scene = bare_scene();
    scene.grid.opacity = Some(0.3);
    scene.background_offset = Some(Vec2 { x: 20.0, y: 10.0 });
    scene.background_scale = Some(1.1);
    let v = serde_json::to_value(&scene).unwrap();
    assert_eq!(v["grid"]["opacity"], serde_json::json!(0.3f32));
    assert_eq!(
        v["backgroundOffset"],
        serde_json::json!({ "x": 20.0, "y": 10.0 })
    );
    assert_eq!(v["backgroundScale"], serde_json::json!(1.1f32));
    let back: SceneEngine = serde_json::from_value(v).unwrap();
    assert_eq!(back, scene);
}

#[test]
fn scene_engine_admits_absent_and_in_range_grid_and_background_fields() {
    assert!(bare_scene().validate().is_ok());
    for opacity in [0.0, 0.5, 1.0] {
        let mut scene = bare_scene();
        scene.grid.opacity = Some(opacity);
        assert!(scene.validate().is_ok(), "{opacity} must be admitted");
    }
    for scale in [MIN_BACKGROUND_SCALE, 1.0, MAX_BACKGROUND_SCALE] {
        let mut scene = bare_scene();
        scene.background_scale = Some(scale);
        assert!(scene.validate().is_ok(), "{scale} must be admitted");
    }
}

#[test]
fn scene_engine_rejects_a_grid_opacity_outside_zero_to_one() {
    for bad in [-0.1, 1.5, f32::NAN, f32::INFINITY] {
        let mut scene = bare_scene();
        scene.grid.opacity = Some(bad);
        assert!(scene.validate().is_err(), "{bad} must be rejected");
    }
}

#[test]
fn scene_engine_rejects_a_background_scale_outside_the_range() {
    for bad in [0.0, 0.05, 10.5, f32::NAN, f32::INFINITY] {
        let mut scene = bare_scene();
        scene.background_scale = Some(bad);
        assert!(scene.validate().is_err(), "{bad} must be rejected");
    }
}

#[test]
fn scene_engine_rejects_a_nonfinite_background_offset() {
    let mut scene = bare_scene();
    scene.background_offset = Some(Vec2 {
        x: f64::NAN,
        y: 0.0,
    });
    assert!(scene.validate().is_err());
}

#[test]
fn world_settings_default_has_no_audio_overlay() {
    assert!(WorldSettingsEngine::default().audio.is_none());
}

#[test]
fn world_settings_rejects_nonfinite_through_wall_gain() {
    let settings = WorldSettingsEngine {
        audio: Some(AudioOverlay {
            through_wall_gain: Some(f64::INFINITY),
            ..AudioOverlay::default()
        }),
        ..WorldSettingsEngine::default()
    };
    assert!(settings.validate().is_err());
}

#[test]
fn audio_overlay_default_is_all_absent() {
    let overlay = AudioOverlay::default();
    assert!(overlay.spatial.is_none());
    assert!(overlay.occlusion.is_none());
    assert!(overlay.through_wall_gain.is_none());
    assert!(overlay.music_start_gain.is_none());
    assert!(overlay.ambience_start_gain.is_none());
    assert!(overlay.sfx_start_gain.is_none());
}

#[test]
fn world_settings_accepts_starting_gains_within_zero_to_one() {
    for gain in [0.0, 0.4, 1.0] {
        let settings = WorldSettingsEngine {
            audio: Some(AudioOverlay {
                music_start_gain: Some(gain),
                ambience_start_gain: Some(gain),
                sfx_start_gain: Some(gain),
                ..AudioOverlay::default()
            }),
            ..WorldSettingsEngine::default()
        };
        assert!(settings.validate().is_ok(), "{gain}");
    }
}

#[test]
fn world_settings_rejects_a_starting_gain_outside_zero_to_one() {
    for gain in [-0.1, 1.01, f64::NAN, f64::INFINITY] {
        for overlay in [
            AudioOverlay {
                music_start_gain: Some(gain),
                ..AudioOverlay::default()
            },
            AudioOverlay {
                ambience_start_gain: Some(gain),
                ..AudioOverlay::default()
            },
            AudioOverlay {
                sfx_start_gain: Some(gain),
                ..AudioOverlay::default()
            },
        ] {
            let settings = WorldSettingsEngine {
                audio: Some(overlay),
                ..WorldSettingsEngine::default()
            };
            assert!(settings.validate().is_err(), "{gain}");
        }
    }
}

#[test]
fn world_settings_accepts_a_late_sound_wait_of_zero_or_more_seconds() {
    for wait in [0.0, 5.0, 120.0] {
        let settings = WorldSettingsEngine {
            audio: Some(AudioOverlay {
                late_sound_wait_secs: Some(wait),
                ..AudioOverlay::default()
            }),
            ..WorldSettingsEngine::default()
        };
        assert!(settings.validate().is_ok(), "{wait}");
    }
}

#[test]
fn world_settings_rejects_a_negative_or_nonfinite_late_sound_wait() {
    for wait in [-1.0, f64::NAN, f64::INFINITY] {
        let settings = WorldSettingsEngine {
            audio: Some(AudioOverlay {
                late_sound_wait_secs: Some(wait),
                ..AudioOverlay::default()
            }),
            ..WorldSettingsEngine::default()
        };
        assert!(settings.validate().is_err(), "{wait}");
    }
}
