// Generated from src-tauri/src/audiobooks/downloads.rs; do not edit. Regenerate: HARBOR_WRITE_BINDINGS=1 cargo test export_bindings

export type AudiobooksDownloadChapter = { id: string, url: string, };

export type AudiobooksDownloadArgs = { bookId: string, title: string, cover?: string | null, book: string, chapters: Array<AudiobooksDownloadChapter>, };

export type AudiobooksDownloadTarget = { bookId: string, };

export type AudiobookDownload = { bookId: string, title: string, chapterCount: number, chaptersDone: number, bytes: number, downloading: boolean, cover: string | null, book: string, };

export type AudiobookDownloads = { books: Array<AudiobookDownload>, totalBytes: number, };

export type AudiobookDownloadPhase = "downloading" | "done" | "canceled" | "failed";

export type AudiobookDownloadEvent = { bookId: string, phase: AudiobookDownloadPhase, chapterCount: number, chaptersDone: number, received: number, total: number | null, error: string | null, };
