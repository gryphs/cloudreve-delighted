import { Box, Divider, Typography } from "@mui/material";
import Fuse from "fuse.js";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { sendFullTextSearch } from "../../../api/api";
import type { FileResponse, FullTextSearchResult } from "../../../api/explorer";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import SessionManager from "../../../session";
import { canSuggest, SearchDraft } from "../../../util/search";
import { isWorkspaceFile } from "../../../util/workspace";
import { FileManagerIndex } from "../FileManager";
import FullTextSearchResultList from "./FullTextSearchResult";
import FuzzySearchResult from "./FuzzySearchResult";

interface SuggestionProps {
  query: string;
  accountId: string;
}

function FullTextSuggestions({ query, accountId }: SuggestionProps) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [offset, setOffset] = useState(0);
  const [results, setResults] = useState<FullTextSearchResult[]>([]);
  const [next, setNext] = useState<number>();
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (SessionManager.currentLoginOrNull()?.user.id !== accountId) return;
    const controller = new AbortController();
    const active = () => !controller.signal.aborted && SessionManager.currentLoginOrNull()?.user.id === accountId;
    dispatch(sendFullTextSearch(query, offset, controller.signal))
      .then(({ hits = [], total }) => {
        if (!active()) return;
        const visible = hits.filter(({ file }) => isWorkspaceFile(file, accountId));
        setResults((previous) => {
          const byId = new Map(previous.map((row) => [row.file.id, row]));
          visible.forEach((row) => byId.set(row.file.id, row));
          return Array.from(byId.values());
        });
        const consumed = offset + hits.length;
        setNext(hits.length && consumed < total ? consumed : undefined);
      })
      .catch(() => {
        if (active()) setNext(undefined);
      })
      .finally(() => {
        if (active()) setLoading(false);
      });
    return () => controller.abort();
  }, [dispatch, query, accountId, offset]);

  if (!results.length && !loading) return null;
  return (
    <>
      <Divider />
      <Typography variant="body2" color="text.secondary" sx={{ px: 3, pt: 1.5, fontWeight: 600 }}>
        {t("navbar.fullTextSearch")}
      </Typography>
      <FullTextSearchResultList
        results={results}
        loading={loading}
        hasMore={next !== undefined}
        onLoadMore={() => {
          if (loading || next === undefined) return;
          setLoading(true);
          setOffset(next);
        }}
      />
    </>
  );
}

function Suggestions({ query, accountId }: SuggestionProps) {
  const { t } = useTranslation();
  const tree = useAppSelector((state) => state.fileManager[FileManagerIndex.main].tree);
  const fullText = useAppSelector((state) => state.siteConfig.explorer?.config?.full_text_search);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (SessionManager.currentLoginOrNull()?.user.id === accountId) setReady(true);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [accountId]);

  const files = useMemo(() => {
    if (!ready) return [];
    const candidates = Object.values(tree)
      .map((entry) => entry.file)
      .filter((file): file is FileResponse => !!file && isWorkspaceFile(file, accountId));
    return new Fuse(candidates, { keys: ["name"] }).search(query, { limit: 50 }).map((row) => row.item);
  }, [accountId, query, ready, tree]);

  if (!ready || SessionManager.currentLoginOrNull()?.user.id !== accountId) return null;
  return (
    <Box>
      {fullText && <FullTextSuggestions query={query} accountId={accountId} />}
      {files.length > 0 && (
        <>
          <Divider />
          <Typography variant="body2" color="text.secondary" sx={{ px: 3, pt: 1.5, fontWeight: 600 }}>
            {t("navbar.recentlyViewed")}
          </Typography>
          <FuzzySearchResult keyword={query} files={files} />
        </>
      )}
    </Box>
  );
}

// A key change drops all rows immediately, cancels debounce and aborts both
// the initial request and any pagination request still in flight.
export default function SearchSuggestions({ draft, accountId }: { draft: SearchDraft; accountId?: string }) {
  if (!accountId || !canSuggest(draft, accountId)) return null;
  const query = draft.params.name!.join(" ");
  return <Suggestions key={JSON.stringify([accountId, draft.base, query])} query={query} accountId={accountId} />;
}
