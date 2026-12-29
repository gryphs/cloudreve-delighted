import { enqueueSnackbar } from "notistack";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CommentStatus,
  createComment,
  deleteComment,
  FileComment,
  listComments,
  updateComment,
} from "../../../../api/comments";
import { affects, shareRoot, useFileChanges } from "../../../../hooks/useFileChanges";
import { useAppDispatch } from "../../../../redux/hooks";
import SessionManager from "../../../../session";
import { DiscussionTarget, failureType, inDiscussion, validBody } from "./model";

type Status = Exclude<CommentStatus, "all">;
type Failure = ReturnType<typeof failureType>;
export type CommentAction =
  | { kind: "start"; source?: undefined }
  | { kind: "edit" | "reply" | "delete" | "resolve" | "reopen"; source: FileComment };

export function mayPerform(action: CommentAction): boolean {
  const { kind, source } = action;
  switch (kind) {
    case "start":
      return true;
    case "edit":
      return !source.deleted && !!source.can_edit;
    case "delete":
      return !source.deleted && !!source.can_delete;
    case "reply":
      return !source.parent_id && !source.resolved && !!source.can_reply;
    case "resolve":
      return !source.parent_id && !source.resolved && !!source.can_resolve;
    case "reopen":
      return !source.parent_id && !!source.resolved && !!source.can_resolve;
  }
}

const sameAccount = (target: DiscussionTarget) => SessionManager.currentLoginOrNull()?.user.id === target.accountId;

interface Page {
  rows: FileComment[];
  next?: string;
  failure?: Failure;
}

// Keep separate cursors for topics and the one expanded conversation. Refresh
// the visible pages after a change, including the parent's server revision.
function usePage(
  target: DiscussionTarget,
  status: Status,
  version: number,
  live: number,
  parentId?: string,
  enabled = true,
) {
  const dispatch = useAppDispatch();
  const [history, setHistory] = useState<string[]>([]);
  const token = history[history.length - 1];
  // Loading extended metadata replaces the file object without changing
  // the conversation. Preserve the active page and its in-flight request.
  const { accountId, file_id, uri, shareId } = target;
  const request = useMemo(
    () => ({ target: { accountId, file_id, uri, shareId }, status, version, parentId, token, enabled }),
    [accountId, file_id, uri, shareId, status, version, parentId, token, enabled],
  );
  const [result, setResult] = useState<Page & { request: typeof request }>();

  useEffect(() => {
    const { target, status, parentId, token, enabled } = request;
    if (!enabled || !sameAccount(target)) return;
    const controller = new AbortController();
    const active = () => !controller.signal.aborted && sameAccount(target);
    dispatch(listComments(target, status, parentId, token, controller.signal))
      .then(({ comments, pagination }) => {
        if (!active()) return;
        const rows = comments.filter((row) => inDiscussion(row, target, parentId));
        setResult({ request, rows, next: pagination.next_token });
      })
      .catch((error) => {
        if (active()) setResult({ request, rows: [], failure: failureType(error) });
      });
    return () => controller.abort();
  }, [dispatch, request, live]);

  const current = result?.request === request ? result : undefined;
  return {
    rows: current?.rows ?? [],
    loading: enabled && !current,
    failure: current?.failure,
    page: history.length + 1,
    hasNext: !!current?.next,
    next: () => {
      if (current?.next) setHistory([...history, current.next]);
    },
    previous: () => setHistory(history.slice(0, -1)),
    first: () => setHistory([]),
  };
}
export type DiscussionPage = ReturnType<typeof usePage>;

export function useDiscussion(target: DiscussionTarget) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [status, setStatus] = useState<Status>("open");
  const [version, setVersion] = useState(0);
  const [expanded, setExpanded] = useState<string>();
  const [editor, setEditor] = useState<CommentAction>();
  const [reviewed, setReviewed] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController>();
  useEffect(() => () => pending.current?.abort(), []);

  const [live, setLive] = useState(0);
  const topics = usePage(target, status, version, live);
  const parent = topics.rows.find((row) => row.id === expanded);
  const replies = usePage(target, status, version, live, expanded, !!parent?.reply_count);
  const denied = [topics.failure, replies.failure, failure].includes("denied");

  const expand = (id?: string) => {
    if (expanded !== id) replies.first();
    setExpanded(id);
  };
  const changeStatus = (next: Status) => {
    setStatus(next);
    topics.first();
    expand();
  };
  const refresh = () => {
    setVersion((n) => n + 1);
    setFailure(undefined);
    if (editor) setReviewed(true);
  };
  const showEditor = (action?: CommentAction) => {
    if (pending.current) return;
    setEditor(action);
    setReviewed(false);
    if (failure !== "denied") setFailure(undefined);
  };

  const submit = async (action: CommentAction, body = "") => {
    if (pending.current || denied || !sameAccount(target) || !mayPerform(action)) return;
    const { kind, source } = action;
    if ((kind === "edit" || kind === "start" || kind === "reply") && !validBody(body)) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setBusy(true);
    setFailure(undefined);
    try {
      switch (kind) {
        case "start":
        case "reply":
          await dispatch(createComment(target, body, source?.id, signal));
          break;
        case "delete":
          await dispatch(deleteComment(target, source, signal));
          break;
        case "edit":
          await dispatch(updateComment(target, source, { body }, signal));
          break;
        case "resolve":
        case "reopen":
          await dispatch(updateComment(target, source, { resolved: kind === "resolve" }, signal));
          break;
      }
      if (signal.aborted || !sameAccount(target)) return;
      if (kind === "start") changeStatus("open");
      if (kind === "reply") expand(source.id);
      if ((kind === "resolve" || kind === "reopen") && expanded === source.id) expand();
      setEditor(undefined);
      setVersion((n) => n + 1);
      enqueueSnackbar(t(`discussion.${kind}Success`), { variant: "success" });
    } catch (error) {
      if (!signal.aborted && sameAccount(target)) setFailure(failureType(error));
    } finally {
      pending.current = undefined;
      if (!signal.aborted) setBusy(false);
    }
  };

  // An explicit refresh keeps the draft intact and exposes the latest text
  // alongside it. Never reuse an earlier revision or a vanished permission.
  let latest = editor;
  if (editor?.source && reviewed) {
    const page = editor.source.parent_id ? replies : topics;
    const source = page.rows.find((row) => row.id === editor.source.id);
    latest = source ? { ...editor, source } : undefined;
  }
  useFileChanges((changes) => {
    if (!affects(changes, shareRoot(target.uri), "discussion", "files", "shares")) return;
    // Freeze the revision the author actually reviewed. A background
    // update must not turn a stale draft into an unconditional overwrite.
    if (reviewed && editor?.source) {
      if (latest?.source) setEditor(latest);
      setReviewed(false);
    }
    setLive((n) => n + 1);
  });
  const validAction = latest && mayPerform(latest) && !denied && failure !== "conflict" ? latest : undefined;

  return {
    status,
    changeStatus,
    topics,
    replies,
    expanded,
    expand,
    refresh,
    editor,
    showEditor,
    latest,
    reviewed,
    validAction,
    submit,
    busy,
    denied,
    failure,
  };
}
