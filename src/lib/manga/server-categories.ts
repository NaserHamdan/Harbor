import { useEffect, useState } from "react";
import { listMangaSources } from "./sources";
import { encodeMangaId, makeClient, makeServer } from "./sources/suwayomi/model";
import { gqlCategories, gqlCategoryManga } from "./sources/suwayomi/graphql";
import { subscribeMangaLibraryChanged } from "./library-events";

export type ServerCategory = {
  key: string;
  name: string;
  /** Harbor favorite ids (`sourceId::ext~id`) in this category. */
  ids: ReadonlySet<string>;
};

async function loadCategories(): Promise<ServerCategory[]> {
  const out: ServerCategory[] = [];
  const sources = listMangaSources().filter((s) => s.kind === "suwayomi" && !!s.baseUrl);
  for (const source of sources) {
    const client = makeClient(makeServer(source.baseUrl));
    const categories = await gqlCategories(client).catch(() => []);
    const sorted = [...categories].sort((a, b) => Number(a?.order) - Number(b?.order));
    for (const category of sorted) {
      if (category?.id == null) continue;
      const nodes = await gqlCategoryManga(client, String(category.id)).catch(() => null);
      if (!nodes) continue;
      const ids = new Set<string>();
      for (const node of nodes) {
        if (node?.id == null || node?.sourceId == null) continue;
        ids.add(`${source.id}::${encodeMangaId(String(node.sourceId), String(node.id))}`);
      }
      out.push({
        key: `${source.id}:${category.id}`,
        name: String(category.name ?? category.id),
        ids,
      });
    }
  }
  return out;
}

/** The categories of every Suwayomi server, mapped to Harbor favorite ids. */
export function useServerCategories(): ServerCategory[] {
  const [categories, setCategories] = useState<ServerCategory[]>([]);
  useEffect(() => {
    let cancelled = false;
    const refresh = () =>
      void loadCategories().then((next) => {
        if (!cancelled) setCategories(next);
      });
    refresh();
    const off = subscribeMangaLibraryChanged(refresh);
    return () => {
      cancelled = true;
      off();
    };
  }, []);
  return categories;
}
