import { listMangaSources } from "./sources";
import { decodeMangaId, isDigits } from "./sources/suwayomi/model";

const AGG_SEP = "::";

/** The Suwayomi server and numeric manga id a Harbor manga id lives on, when it lives on one. */
export function suwayomiTargetFor(manga: {
  id: string;
  sourceId?: string;
}): { base: string; mangaId: number } | null {
  const at = manga.id.indexOf(AGG_SEP);
  const owner = at >= 0 ? manga.id.slice(0, at) : manga.sourceId;
  const raw = at >= 0 ? manga.id.slice(at + AGG_SEP.length) : manga.id;
  if (!owner) return null;
  const source = listMangaSources().find((s) => s.id === owner);
  if (!source || source.kind !== "suwayomi" || !source.baseUrl) return null;
  const parsed = decodeMangaId(raw);
  if (!parsed || !isDigits(parsed.mangaId)) return null;
  return { base: source.baseUrl, mangaId: Number(parsed.mangaId) };
}
