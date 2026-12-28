import AddRounded from "@mui/icons-material/AddRounded";
import DeleteOutlineRounded from "@mui/icons-material/DeleteOutlineRounded";
import EditOutlined from "@mui/icons-material/EditOutlined";
import ExpandLessRounded from "@mui/icons-material/ExpandLessRounded";
import ExpandMoreRounded from "@mui/icons-material/ExpandMoreRounded";
import RefreshRounded from "@mui/icons-material/RefreshRounded";
import {
  Alert,
  Box,
  Button,
  Chip,
  IconButton,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileComment } from "../../../../api/comments";
import LoadingCircle from "../../../Common/LoadingCircle";
import TimeBadge from "../../../Common/TimeBadge";
import CommentEditor, { ScopeLabel } from "./CommentEditor";
import type { DiscussionTarget } from "./model";
import { DiscussionPage, mayPerform, useDiscussion } from "./useDiscussion";

type DiscussionState = ReturnType<typeof useDiscussion>;
interface ConversationProps {
  state: DiscussionState;
  target: DiscussionTarget;
}

function CommentText({ comment }: { comment: FileComment }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  if (comment.deleted)
    return (
      <Typography variant="body2" color="text.secondary">
        {t("discussion.deleted")}
      </Typography>
    );
  const long = comment.body.length > 360 || comment.body.split("\n", 9).length > 8;
  return (
    <>
      <Typography
        component="div"
        variant="body2"
        dir="auto"
        sx={{
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          ...(long &&
            !expanded && {
              display: "-webkit-box",
              WebkitLineClamp: 8,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }),
        }}
      >
        {comment.body}
      </Typography>
      {long && (
        <Button
          size="small"
          aria-expanded={expanded}
          sx={{ alignSelf: "flex-start" }}
          onClick={() => setExpanded(!expanded)}
        >
          {t(expanded ? "discussion.less" : "discussion.more")}
        </Button>
      )}
    </>
  );
}

function CommentRow({ target, state, comment }: ConversationProps & { comment: FileComment }) {
  const { t } = useTranslation();
  const { busy, showEditor, submit, expanded, expand } = state;
  const repliesVisible = expanded === comment.id;
  const toggle = { kind: comment.resolved ? "reopen" : "resolve", source: comment } as const;
  const hasReplies = !comment.parent_id && !!comment.reply_count;
  return (
    <Stack component="article" gap={0.5} py={1.5} borderTop={1} borderColor="divider">
      <Stack direction="row" flexWrap="wrap" alignItems="baseline" columnGap={1}>
        <Typography variant="body2" fontWeight={600} sx={{ overflowWrap: "anywhere" }}>
          {comment.author?.nickname || t("discussion.deletedUser")}
        </Typography>
        <TimeBadge datetime={comment.created_at} variant="caption" color="text.secondary" />
      </Stack>
      {!target.shareId && !comment.parent_id && <ScopeLabel target={target} source={comment} />}
      <CommentText comment={comment} />
      <Stack
        direction="row"
        alignItems="center"
        flexWrap="wrap"
        sx={{ "& .MuiButton-root": { minWidth: 0, textTransform: "none" } }}
      >
        {mayPerform({ kind: "reply", source: comment }) && (
          <Button size="small" disabled={busy} onClick={() => showEditor({ kind: "reply", source: comment })}>
            {t("discussion.reply")}
          </Button>
        )}
        {mayPerform(toggle) && (
          <Button size="small" disabled={busy} onClick={() => submit(toggle)}>
            {t(`discussion.${toggle.kind}`)}
          </Button>
        )}
        <Box flexGrow={1} />
        {mayPerform({ kind: "edit", source: comment }) && (
          <Tooltip title={busy ? "" : t("fileManager.edit")}>
            <IconButton
              size="small"
              disabled={busy}
              aria-label={t("fileManager.edit")}
              onClick={() => showEditor({ kind: "edit", source: comment })}
            >
              <EditOutlined fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
        {mayPerform({ kind: "delete", source: comment }) && (
          <Tooltip title={busy ? "" : t("fileManager.delete")}>
            <IconButton
              size="small"
              disabled={busy}
              aria-label={t("fileManager.delete")}
              onClick={() => showEditor({ kind: "delete", source: comment })}
            >
              <DeleteOutlineRounded fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
      </Stack>
      {hasReplies && (
        <Button
          size="small"
          disabled={busy}
          aria-expanded={repliesVisible}
          onClick={() => expand(repliesVisible ? undefined : comment.id)}
          sx={{ alignSelf: "flex-start", textTransform: "none" }}
          endIcon={repliesVisible ? <ExpandLessRounded /> : <ExpandMoreRounded />}
        >
          {t("discussion.responses", { count: comment.reply_count })}
        </Button>
      )}
      {hasReplies && repliesVisible && (
        <Box sx={{ borderInlineStart: 2, borderColor: "divider", paddingInlineStart: 1.5 }}>
          <Comments target={target} state={state} page={state.replies} />
        </Box>
      )}
    </Stack>
  );
}

function Comments({ target, state, page }: ConversationProps & { page: DiscussionPage }) {
  const { t } = useTranslation();
  const { page: number, hasNext, rows, loading, failure } = page;
  const move = (next: boolean) => {
    if (page === state.topics) state.expand();
    if (next) page.next();
    else page.previous();
  };
  return (
    <>
      {loading && <LoadingCircle aria-label={t("discussion.title")} sx={{ my: 1 }} />}
      {failure && (
        <Alert severity="error" action={<Button onClick={state.refresh}>{t("uploader.retry")}</Button>}>
          {t("discussion.loadError")}
        </Alert>
      )}
      {!loading && !failure && !rows.length && !hasNext && (
        <Typography role="status" variant="body2" color="text.secondary" py={2}>
          {t(
            number > 1 || page === state.replies
              ? "discussion.emptyPage"
              : state.status === "open"
                ? "discussion.emptyOpen"
                : "discussion.emptyResolved",
          )}
        </Typography>
      )}
      {rows.map((comment) => (
        <CommentRow key={comment.id} target={target} state={state} comment={comment} />
      ))}
      {(number > 1 || hasNext) && (
        <Stack direction="row" flexWrap="wrap" gap={0.5} alignItems="center" justifyContent="space-between">
          <Button size="small" onClick={() => move(false)} disabled={state.busy || loading || number === 1}>
            {t("discussion.previous")}
          </Button>
          <Typography variant="caption">{number}</Typography>
          <Button size="small" onClick={() => move(true)} disabled={state.busy || loading || !hasNext}>
            {t("discussion.next")}
          </Button>
        </Stack>
      )}
    </>
  );
}

export default function Discussion({ target }: { target: DiscussionTarget }) {
  const { t } = useTranslation();
  const state = useDiscussion(target);
  const { status, changeStatus, busy, topics, editor, showEditor, refresh, failure, denied } = state;
  const error = denied ? "denied" : failure;
  return (
    <Stack gap={1.25} sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
      {target.shareId && (
        <Chip
          size="small"
          variant="outlined"
          sx={{ alignSelf: "flex-start", maxWidth: "100%" }}
          label={t("discussion.sharedScope", { id: target.shareId })}
        />
      )}
      <Stack direction="row" alignItems="center" gap={1}>
        <Button
          variant="outlined"
          fullWidth
          disabled={busy || denied || topics.loading || !!topics.failure}
          onClick={() => showEditor({ kind: "start" })}
          startIcon={<AddRounded />}
          sx={{ textTransform: "none" }}
        >
          {t("discussion.start")}
        </Button>
        <IconButton disabled={busy || topics.loading} onClick={refresh} aria-label={t("fileManager.refresh")}>
          <RefreshRounded />
        </IconButton>
      </Stack>
      <ToggleButtonGroup
        size="small"
        fullWidth
        exclusive
        disabled={busy}
        aria-label={t("discussion.title")}
        value={status}
        onChange={(_, next) => {
          if (next) changeStatus(next);
        }}
        sx={{ "& .MuiToggleButton-root": { textTransform: "none" } }}
      >
        <ToggleButton value="open">{t("discussion.open")}</ToggleButton>
        <ToggleButton value="resolved">{t("discussion.resolved")}</ToggleButton>
      </ToggleButtonGroup>
      {busy && !editor && <LoadingCircle aria-label={t("discussion.title")} size={20} />}
      {error && !editor && (
        <Alert severity="warning" action={<Button onClick={refresh}>{t("fileManager.refresh")}</Button>}>
          {t(`discussion.${error}`)}
        </Alert>
      )}
      {!denied && <Comments state={state} target={target} page={topics} />}
      {editor && <CommentEditor action={editor} state={state} target={target} />}
    </Stack>
  );
}
