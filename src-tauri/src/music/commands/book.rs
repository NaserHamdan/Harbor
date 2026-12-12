//! Audiobook "book mode": a chapter plays through the same engine as music, so only one
//! of them ever owns the output. The book's speed, pitch correction and chapter markers
//! live here; queueing, progress and sync live in `src/lib/audiobooks/book-mode/`.
use super::super::audio::{book_speed, BookChapterMark, BookFilters};
use super::super::{m3u, MusicState, MusicStream, MusicTrack, ACTIVE_MODULE, ACTIVE_STREAM};

/// Every audiobook chapter carries this connector, which keeps it out of music history,
/// Last.fm and the music queue's event handling.
pub(crate) const AUDIOBOOK_CONNECTOR: &str = "audiobook";

pub(crate) fn is_audiobook(track: &MusicTrack) -> bool {
    track.connector_id.as_deref() == Some(AUDIOBOOK_CONNECTOR)
}

/// A chapter must name its own stream: books are never resolved through a music source.
fn chapter_stream(track: &MusicTrack) -> Result<MusicStream, String> {
    if !is_audiobook(track) {
        return Err("Not an audiobook chapter".to_string());
    }
    let url = track
        .playback_url
        .as_deref()
        .map(str::trim)
        .filter(|url| !url.is_empty() && url.len() <= 16_384 && !url.contains('\0'))
        .ok_or_else(|| "Audiobook chapter has no stream".to_string())?;
    let remote = url.starts_with("https://") || url.starts_with("http://");
    if !remote && !std::path::Path::new(url).is_absolute() {
        return Err("Audiobook chapter stream is invalid".to_string());
    }
    Ok(MusicStream {
        url: url.to_string(),
        mime_type: "audio/mpeg".to_string(),
        bitrate: 0,
        http_headers: Default::default(),
    })
}

/// The saved copy of a chapter, when this one was downloaded. The ids must name the track,
/// so a stale call can never swap in another book's file.
fn downloaded_chapter(
    app: &tauri::AppHandle,
    track: &MusicTrack,
    book_id: Option<String>,
    chapter_id: Option<String>,
) -> Option<String> {
    let (book_id, chapter_id) = (book_id?, chapter_id?);
    if track.id != format!("{AUDIOBOOK_CONNECTOR}:{book_id}:{chapter_id}") {
        return None;
    }
    crate::audiobooks::downloads::chapter_file(app, &book_id, &chapter_id)
        .map(|path| path.to_string_lossy().to_string())
}

/// Starts one chapter at `speed` and returns the speed the engine applied.
#[tauri::command]
pub async fn music_book_play(
    app: tauri::AppHandle,
    state: tauri::State<'_, MusicState>,
    mut track: MusicTrack,
    speed: f64,
    volume: Option<f64>,
    filters: Option<BookFilters>,
    book_id: Option<String>,
    chapter_id: Option<String>,
) -> Result<f64, String> {
    if let Some(path) = downloaded_chapter(&app, &track, book_id, chapter_id) {
        track.playback_url = Some(path);
    }
    let stream = chapter_stream(&track)?;
    let request = state.begin_play_request();
    super::playback::play_stream(
        app,
        state.clone(),
        request,
        track,
        stream,
        volume.unwrap_or(0.82),
    )
    .await
    .map_err(|error| crate::music::mpv_errors::describe(&error))?;
    if !state.is_current_play_request(request) {
        return Ok(book_speed(speed));
    }
    let applied = apply_book_speed(&state, speed).await?;
    if let Some(filters) = filters.filter(|filters| *filters != BookFilters::default()) {
        // A filter the engine rejects must not stop the chapter: it plays unfiltered.
        let _ = apply_book_filters(&state, filters).await;
    }
    Ok(applied)
}

/// Voice boost and skip silence for the playing book.
#[tauri::command]
pub async fn music_book_filters(
    state: tauri::State<'_, MusicState>,
    filters: BookFilters,
) -> Result<(), String> {
    apply_book_filters(&state, filters).await
}

#[tauri::command]
pub async fn music_book_speed(
    state: tauri::State<'_, MusicState>,
    speed: f64,
) -> Result<f64, String> {
    apply_book_speed(&state, speed).await
}

/// Chapter markers embedded in the playing file. Empty for books whose chapters are
/// separate files, which is every LibriVox book.
#[tauri::command]
pub async fn music_book_chapters(
    state: tauri::State<'_, MusicState>,
) -> Result<Vec<BookChapterMark>, String> {
    Ok(match state.active_engine() {
        ACTIVE_STREAM => state.engine.book_chapters().await,
        ACTIVE_MODULE => serde_json::from_value(
            m3u::module_request_async(serde_json::json!({
                "command": "mpv_book_chapters", "deck": 0
            }))
            .await?,
        )
        .unwrap_or_default(),
        _ => Vec::new(),
    })
}

async fn apply_book_speed(state: &MusicState, speed: f64) -> Result<f64, String> {
    match state.active_engine() {
        ACTIVE_STREAM => state.engine.set_book_speed(speed).await,
        ACTIVE_MODULE => {
            let applied = m3u::module_request_async(serde_json::json!({
                "command": "mpv_book_speed", "deck": 0, "speed": speed
            }))
            .await?;
            Ok(applied.as_f64().unwrap_or_else(|| book_speed(speed)))
        }
        _ => Err("No audiobook is playing".to_string()),
    }
}

async fn apply_book_filters(state: &MusicState, filters: BookFilters) -> Result<(), String> {
    match state.active_engine() {
        ACTIVE_STREAM => state.engine.set_book_filters(filters).await,
        ACTIVE_MODULE => m3u::module_request_async(serde_json::json!({
            "command": "mpv_book_filters", "deck": 0,
            "voiceBoost": filters.voice_boost, "skipSilence": filters.skip_silence
        }))
        .await
        .map(|_| ()),
        _ => Err("No audiobook is playing".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chapter(connector: Option<&str>, url: Option<&str>) -> MusicTrack {
        MusicTrack {
            explicit: None,
            version: None,
            media_kind: None,
            id: "audiobook:librivox:1:2".to_string(),
            connector_id: connector.map(str::to_string),
            source_id: None,
            playback_url: url.map(str::to_string),
            title: "Chapter 2".to_string(),
            artist: "Author".to_string(),
            album: Some("Book".to_string()),
            artwork: String::new(),
            duration_seconds: 600,
            duration_label: "10:00".to_string(),
        }
    }

    #[test]
    fn chapters_play_only_their_own_http_or_absolute_stream() {
        let url = "https://archive.org/download/book/chapter_02.mp3";
        assert_eq!(
            chapter_stream(&chapter(Some(AUDIOBOOK_CONNECTOR), Some(url)))
                .expect("remote chapter")
                .url,
            url
        );
        assert!(chapter_stream(&chapter(Some("youtube"), Some(url))).is_err());
        assert!(chapter_stream(&chapter(Some(AUDIOBOOK_CONNECTOR), None)).is_err());
        assert!(chapter_stream(&chapter(Some(AUDIOBOOK_CONNECTOR), Some("  "))).is_err());
        assert!(
            chapter_stream(&chapter(Some(AUDIOBOOK_CONNECTOR), Some("relative/a.mp3"))).is_err()
        );
        assert!(chapter_stream(&chapter(
            Some(AUDIOBOOK_CONNECTOR),
            Some("file:///etc/passwd")
        ))
        .is_err());
    }
}
