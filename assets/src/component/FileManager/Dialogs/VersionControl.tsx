import {
  Alert,
  Box,
  Button,
  DialogContent,
  IconButton,
  ListItemText,
  Menu,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { deleteVersion, getFileInfo } from "../../../api/api";
import { Entity, EntityType, FileResponse, FileType } from "../../../api/explorer";
import { closeVersionControlDialog } from "../../../redux/globalStateSlice";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import { confirmOperation } from "../../../redux/thunks/dialog";
import { affects, shareRoot, useFileChanges } from "../../../hooks/useFileChanges";
import { downloadSingleFile } from "../../../redux/thunks/download";
import { setFileVersion } from "../../../redux/thunks/file";
import { updateUserCapacity } from "../../../redux/thunks/filemanager";
import { openViewers } from "../../../redux/thunks/viewer";
import SessionManager from "../../../session";
import { sizeToString } from "../../../util";
import AutoHeight from "../../Common/AutoHeight";
import LoadingCircle from "../../Common/LoadingCircle";
import { NoWrapTableCell, StyledTableContainerPaper } from "../../Common/StyledComponents";
import TimeBadge from "../../Common/TimeBadge";
import { AnonymousUser } from "../../Common/User/UserAvatar";
import UserBadge from "../../Common/User/UserBadge";
import DraggableDialog from "../../Dialogs/DraggableDialog";
import MoreVertical from "../../Icons/MoreVertical";
import { SquareMenuItem } from "../ContextMenu/ContextMenu";
import { FileManagerIndex } from "../FileManager";
import { EncryptionStatusText } from "../Sidebar/BasicInfo";

export default function VersionControl() {
  const open = useAppSelector((state) => state.globalState.versionControlDialogOpen);
  const target = useAppSelector((state) => state.globalState.versionControlDialogFile);
  const accountId = SessionManager.currentLoginOrNull()?.user.id;
  const selectedBy = useMemo(() => SessionManager.currentLoginOrNull()?.user.id, [target]);
  if (!open || !target || accountId !== selectedBy) return null;
  return <VersionDialog key={target.id + ":" + target.path} target={target} accountId={accountId} />;
}

function VersionDialog({ target, accountId }: { target: FileResponse; accountId?: string }) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const theme = useTheme();
  const mobile = useMediaQuery(theme.breakpoints.down("sm"));
  const highlight = useAppSelector((state) => state.globalState.versionControlHighlight);
  const showEncryptionStatus = useAppSelector((state) => state.siteConfig?.explorer?.config?.show_encryption_status);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; entity: Entity; index: number }>();
  const [detail, setDetail] = useState<FileResponse | null>();
  const [loading, setLoading] = useState(false);
  const mounted = useRef(false);
  const restoreFocus = useRef<number>();
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const current = useCallback(
    () => mounted.current && SessionManager.currentLoginOrNull()?.user.id === accountId,
    [accountId],
  );

  // A path may already belong to a different file by the time the dialog
  // opens or a confirmation returns. Copies can even reference the same entity.
  const read = useCallback(async () => {
    if (!current()) return;
    try {
      const file = await dispatch(getFileInfo({ uri: target.path, extended: true }, true));
      if (file.id === target.id && file.path === target.path && file.type === FileType.file) return file;
    } catch {
      // Inaccessible files and failed reads both offer a safe retry.
    }
    return null;
  }, [current, dispatch, target.id, target.path]);

  const [attempt, setAttempt] = useState(0);
  const [live, setLive] = useState(0);
  useFileChanges((changes) => {
    if (affects(changes, shareRoot(target.path), "files", "revoked")) setLive((n) => n + 1);
  });
  useEffect(() => {
    let active = true;
    if (!live) setDetail(undefined);
    read().then((file) => {
      if (active && current()) setDetail(file);
    });
    return () => {
      active = false;
    };
  }, [attempt, current, read, live]);

  useEffect(() => {
    if (loading || detail === undefined || restoreFocus.current === undefined || !content.current) return;
    const buttons = content.current.querySelectorAll<HTMLButtonElement>("button[data-version-action]");
    const button = buttons[Math.min(restoreFocus.current, buttons.length - 1)];
    (button ?? content.current.querySelector("button") ?? content.current).focus();
    restoreFocus.current = undefined;
  }, [loading, detail]);

  const versions = detail?.extended_info?.entities?.filter((e) => e.type === EntityType.version) ?? [];
  const canChange = !!(accountId && target.owned && detail?.owned && menu && menu.entity.id !== detail.primary_entity);

  const handleAction = async (action: "open" | "download" | "current" | "delete") => {
    if (!menu || !detail || loading || !current()) return;
    const { entity, index } = menu;
    setMenu(undefined);
    if (action === "open") {
      dispatch(openViewers(FileManagerIndex.main, target, entity.size, entity.id));
      return;
    }
    if (action === "download") {
      dispatch(downloadSingleFile(target, entity.id));
      return;
    }
    if (!canChange) return;
    restoreFocus.current = index;
    setLoading(true);
    try {
      if (action === "delete") await dispatch(confirmOperation(t("fileManager.deleteVersionWarning")));
      if (!current()) return;
      const fresh = await read();
      if (!current()) return;
      const version = fresh?.extended_info?.entities?.find((e) => e.type === EntityType.version && e.id === entity.id);
      if (!fresh?.owned || !version || version.id === fresh.primary_entity) {
        setDetail(null);
        return;
      }
      if (action === "current") {
        await dispatch(setFileVersion(fresh, version.id, version.size));
        if (current()) setDetail({ ...fresh, primary_entity: version.id, size: version.size });
      } else {
        await dispatch(deleteVersion({ uri: fresh.path, file_id: fresh.id, version: version.id }, accountId));
        if (!current()) return;
        dispatch(updateUserCapacity(FileManagerIndex.main));
        setDetail({
          ...fresh,
          extended_info: fresh.extended_info && {
            ...fresh.extended_info,
            entities: fresh.extended_info.entities?.filter((e) => e.id !== version.id),
          },
        });
      }
    } catch {
      // Cancellation leaves the table unchanged. The request handler reports write failures.
    } finally {
      if (current()) setLoading(false);
    }
  };

  return (
    <>
      <Menu
        anchorEl={menu?.anchor}
        open={!!menu}
        onClose={() => setMenu(undefined)}
        slotProps={{ paper: { sx: { minWidth: 150 } } }}
      >
        <SquareMenuItem onClick={() => handleAction("open")} dense>
          <ListItemText>{t("fileManager.open")}</ListItemText>
        </SquareMenuItem>
        <SquareMenuItem onClick={() => handleAction("download")} dense>
          <ListItemText>{t("fileManager.download")}</ListItemText>
        </SquareMenuItem>
        {canChange && (
          <SquareMenuItem onClick={() => handleAction("current")} dense>
            <ListItemText>{t("fileManager.setAsCurrent")}</ListItemText>
          </SquareMenuItem>
        )}
        {canChange && (
          <SquareMenuItem onClick={() => handleAction("delete")} dense>
            <ListItemText>{t("fileManager.delete")}</ListItemText>
          </SquareMenuItem>
        )}
      </Menu>
      <DraggableDialog
        title={
          <>
            {t("fileManager.manageVersions")} · <bdi>{target.name}</bdi>
          </>
        }
        loading={loading}
        dialogProps={{
          className: "delighted-interactions",
          open: true,
          onClose: () => dispatch(closeVersionControlDialog()),
          fullWidth: true,
          fullScreen: mobile,
          maxWidth: "md",
          "aria-labelledby": "draggable-dialog-title",
          sx: { "& .MuiDialogTitle-root": { overflowWrap: "anywhere" } },
        }}
      >
        <DialogContent
          ref={content}
          tabIndex={-1}
          aria-busy={loading || detail === undefined}
          sx={{ px: { xs: 1.5, sm: 3 } }}
        >
          <AutoHeight>
            {detail === undefined && <LoadingCircle aria-label={t("fileManager.manageVersions")} sx={{ my: 2 }} />}
            {detail === null && (
              <Alert
                severity="warning"
                action={
                  <Button
                    onClick={() => {
                      restoreFocus.current = 0;
                      setAttempt((n) => n + 1);
                    }}
                  >
                    {t("uploader.retry")}
                  </Button>
                }
              >
                {t("workspace.unavailable")}
              </Alert>
            )}
            {detail && highlight && !versions.some((e) => e.id === highlight) && (
              <Alert severity="warning" sx={{ mb: 2 }}>
                {t("fileManager.versionNotFound")}
              </Alert>
            )}
            {detail && versions.length === 0 && (
              <Typography variant="caption" color="text.secondary">
                {t("setting.listEmpty")}
              </Typography>
            )}
            {!!versions.length && (
              <TableContainer className="delighted-enter" component={StyledTableContainerPaper}>
                <Table
                  size="small"
                  aria-label={t("fileManager.manageVersions")}
                  sx={
                    mobile
                      ? {
                          "&, & tbody": { display: "block" },
                          "& tr": {
                            display: "grid",
                            gridTemplateColumns: "44px minmax(0, 1fr) minmax(0, 1fr)",
                            gridTemplateAreas:
                              '"actions time size" "actions author policy" "actions encryption encryption"',
                            alignItems: "center",
                            py: 1,
                            borderBottom: 1,
                            borderColor: "divider",
                          },
                          "& tr:last-child": { borderBottom: 0 },
                          "& tr td, & tr th": { minWidth: 0, border: 0, px: 0.5, py: 0.25, overflowWrap: "anywhere" },
                          "& tr td > button": { maxWidth: "100%" },
                        }
                      : undefined
                  }
                >
                  {!mobile && (
                    <TableHead>
                      <TableRow>
                        <NoWrapTableCell>{t("fileManager.actions")}</NoWrapTableCell>
                        <NoWrapTableCell>{t("fileManager.createdAt")}</NoWrapTableCell>
                        <NoWrapTableCell>{t("fileManager.size")}</NoWrapTableCell>
                        <NoWrapTableCell>{t("fileManager.createdBy")}</NoWrapTableCell>
                        <NoWrapTableCell>{t("fileManager.storagePolicy")}</NoWrapTableCell>
                        {showEncryptionStatus && <NoWrapTableCell>{t("fileManager.encryption")}</NoWrapTableCell>}
                      </TableRow>
                    </TableHead>
                  )}
                  <TableBody>
                    {versions.map((entity, index) => {
                      const primary = entity.id === detail?.primary_entity;
                      const size = sizeToString(entity.size);
                      return (
                        <TableRow
                          key={entity.id}
                          selected={primary}
                          hover
                          sx={{
                            boxShadow: (theme) =>
                              highlight === entity.id ? `inset 0 0 0 2px ${theme.palette.primary.light}` : "none",
                            "&:last-child td, &:last-child th": { border: 0 },
                          }}
                        >
                          <TableCell component="th" scope="row" sx={{ gridArea: "actions" }}>
                            <IconButton
                              disabled={loading}
                              data-version-action=""
                              aria-haspopup="menu"
                              aria-expanded={menu?.entity.id === entity.id}
                              aria-label={`${t("fileManager.actions")} · ${size} · ${entity.created_at}`}
                              onClick={(event) => setMenu({ anchor: event.currentTarget, entity, index })}
                              size={mobile ? "medium" : "small"}
                            >
                              <MoreVertical fontSize="small" />
                            </IconButton>
                          </TableCell>
                          <TableCell sx={{ gridArea: "time" }}>
                            <TimeBadge variant="body2" datetime={entity.created_at} />
                          </TableCell>
                          <TableCell sx={{ gridArea: "size" }}>
                            {size}
                            {primary && (
                              <Typography component="span" variant="caption" color="primary" display="block">
                                {t("storageUsage.current")}
                              </Typography>
                            )}
                          </TableCell>
                          <TableCell sx={{ gridArea: "author" }}>
                            <UserBadge
                              sx={{ width: 20, height: 20 }}
                              textProps={{ variant: "body2" }}
                              user={entity.created_by ?? AnonymousUser}
                            />
                          </TableCell>
                          <TableCell sx={{ gridArea: "policy" }} aria-label={t("fileManager.storagePolicy")}>
                            {entity.storage_policy?.name}
                          </TableCell>
                          {showEncryptionStatus && (
                            <TableCell sx={{ gridArea: "encryption" }}>
                              <EncryptionStatusText
                                flexWrap={mobile}
                                status={{
                                  status: entity.encrypted_with ? "full" : "none",
                                  cipher: entity.encrypted_with ? [entity.encrypted_with] : [],
                                }}
                              />
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </AutoHeight>
        </DialogContent>
      </DraggableDialog>
    </>
  );
}
