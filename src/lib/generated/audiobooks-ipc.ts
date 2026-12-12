// Generated from src-tauri/src/audiobooks/local.rs; do not edit. Regenerate: HARBOR_WRITE_BINDINGS=1 cargo test export_bindings

export type AudiobooksLocalScanArgs = { folders: Array<string>, };

export type LocalAudiobookScan = { books: Array<LocalAudiobook>, missingFolders: Array<string>, unreadable: number, truncated: boolean, };

export type LocalAudiobook = { id: string, folder: string, path: string, title: string, authors: Array<string>, narrators: Array<string>, description?: string | null, genres: Array<string>, language?: string | null, series: Array<LocalSeries>, cover?: string | null, durationSec: number, chapters: Array<LocalAudiobookChapter>, };

export type LocalAudiobookChapter = { id: string, title: string, path: string, durationSec: number, marks: Array<LocalChapterMark>, };

export type LocalChapterMark = { title: string, startSeconds: number, };

export type LocalSeries = { name: string, sequence?: string | null, };
