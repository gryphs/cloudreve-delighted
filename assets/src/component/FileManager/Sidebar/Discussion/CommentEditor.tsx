import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileComment } from "../../../../api/comments";
import { DiscussionTarget, maxCommentLength } from "./model";
import type { CommentAction, useDiscussion } from "./useDiscussion";

export function ScopeLabel({ target, source }: { target: DiscussionTarget; source?: FileComment }) {
  const { t } = useTranslation();
  const shared = source ? source.scope === "shared" : !!target.shareId;
  const id = source?.share_id ?? target.shareId;
  return (
    <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
      {shared ? t(id ? "discussion.sharedScope" : "discussion.otherShare", { id }) : t("discussion.privateScope")}
    </Typography>
  );
}

interface EditorProps {
  target: DiscussionTarget;
  action: CommentAction;
  state: ReturnType<typeof useDiscussion>;
}

export default function CommentEditor({ target, action, state }: EditorProps) {
  const { t } = useTranslation();
  const { validAction, reviewed, latest, busy, denied, failure, refresh, submit, showEditor } = state;
  const [body, setBody] = useState(action.kind === "edit" ? action.source.body : "");
  const deleting = action.kind === "delete";
  const editing = action.kind === "edit";
  const title = deleting ? "discussion.delete" : editing ? "discussion.edit" : `discussion.${action.kind}`;
  const length = Array.from(body).length;
  const tooLong = length > maxCommentLength;
  const loading = state.topics.loading || state.replies.loading;
  const readFailure = state.topics.failure || state.replies.failure;
  const disabled = !validAction || busy || loading || !!readFailure || (!deleting && (!body.trim() || tooLong));
  const error = denied ? "denied" : failure || (readFailure && "loadError");
  const close = () => showEditor();
  const send = () => {
    if (!disabled && validAction) submit(validAction, body);
  };

  return (
    <Dialog
      open
      maxWidth="xs"
      fullWidth
      aria-labelledby="discussion-editor-title"
      onClose={(_, reason) => {
        if (!busy && reason !== "backdropClick") close();
      }}
      sx={{ "& .MuiDialog-paper": { mx: 2, width: "calc(100% - 32px)" } }}
    >
      <DialogTitle id="discussion-editor-title">{t(title)}</DialogTitle>
      <DialogContent>
        <Stack gap={1.5}>
          <ScopeLabel target={target} source={action.source} />
          {deleting && <Typography variant="body2">{t("discussion.confirmDelete")}</Typography>}
          {error && (
            <Alert
              severity={error === "conflict" ? "warning" : "error"}
              action={
                <Button disabled={busy || loading} onClick={refresh}>
                  {t("fileManager.refresh")}
                </Button>
              }
            >
              {t(`discussion.${error}`)}
            </Alert>
          )}
          {reviewed && !error && !loading && !validAction && (
            <Alert severity="warning">{t("discussion.noLongerAvailable")}</Alert>
          )}
          {(busy || loading) && <LinearProgress />}
          {!denied && latest?.source && (!editing || reviewed) && (
            <Box sx={{ bgcolor: "action.hover", p: 1, borderRadius: 1, maxHeight: 140, overflow: "auto" }}>
              <Typography variant="caption" color="text.secondary">
                {t("discussion.currentText")}
              </Typography>
              <Typography variant="body2" sx={{ overflowWrap: "anywhere", whiteSpace: "pre-wrap" }}>
                {latest.source.deleted ? t("discussion.deleted") : latest.source.body}
              </Typography>
            </Box>
          )}
          {!deleting && (
            <TextField
              autoFocus
              fullWidth
              multiline
              minRows={3}
              maxRows={10}
              label={t("discussion.text")}
              value={body}
              error={tooLong}
              helperText={`${length} / ${maxCommentLength}`}
              slotProps={{ input: { readOnly: busy } }}
              onChange={(event) => setBody(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape") event.stopPropagation();
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  send();
                }
              }}
            />
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>
          {t("common:cancel")}
        </Button>
        <Button variant="contained" color={deleting ? "error" : "primary"} onClick={send} disabled={disabled}>
          {t(deleting ? "fileManager.delete" : editing ? "fileManager.save" : "discussion.post")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
