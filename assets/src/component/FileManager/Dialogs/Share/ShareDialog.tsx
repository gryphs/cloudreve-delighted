import Access from "../../Access";
import { FileType } from "../../../../api/explorer";
import SettingsOutlined from "../../../Icons/SettingsOutlined";
import ArrowLeft from "../../../Icons/ArrowLeft";
import {
  Box,
  Checkbox,
  Collapse,
  DialogContent,
  IconButton,
  Stack,
  Tooltip,
  Typography,
  useTheme,
} from "@mui/material";
import dayjs from "dayjs";
import { TFunction } from "i18next";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CSSTransition, SwitchTransition } from "react-transition-group";
import { Share as ShareModel } from "../../../../api/explorer.ts";
import { closeShareLinkDialog } from "../../../../redux/globalStateSlice.ts";
import { useAppDispatch, useAppSelector } from "../../../../redux/hooks.ts";
import { createOrUpdateShareLink } from "../../../../redux/thunks/share.ts";
import { copyToClipboard, sendLink } from "../../../../util";
import AutoHeight from "../../../Common/AutoHeight.tsx";
import { FilledTextField, SmallFormControlLabel } from "../../../Common/StyledComponents.tsx";
import DraggableDialog from "../../../Dialogs/DraggableDialog.tsx";
import CopyOutlined from "../../../Icons/CopyOutlined.tsx";
import Share from "../../../Icons/Share.tsx";
import Tag from "../../../Icons/Tag.tsx";
import { FileManagerIndex } from "../../FileManager.tsx";
import ShareAudience from "./ShareAudience.tsx";
import ShareSettingContent, {
  downloadOptions,
  expireOptions,
  ShareSetting,
  validShareSettings,
} from "./ShareSetting.tsx";

const initialSetting: ShareSetting = {
  expires_val: expireOptions[2],
  downloads_val: downloadOptions[0],
  note_enabled: false,
  note: "",
};

interface ShareLinkPassword {
  shareLink: string;
  password?: string;
}

const shareToSetting = (share: ShareModel, t: TFunction): ShareSetting => {
  const res: ShareSetting = {
    is_private: share.is_private,
    password: share.password,
    use_custom_password: true,
    share_view: share.share_view,
    access: share.access,
    price_enabled: !!share.price,
    price: share.price,
    show_readme: share.show_readme,
    downloads: share.remain_downloads != undefined && share.remain_downloads > 0,
    // "Edit and reactivate" intentionally clears the exhausted limit. An
    // ordinary edit must not refill it or extend the original deadline.
    keep_downloads: !(share.expired && share.remain_downloads === 0),
    keep_expire: true,
    note_enabled: !!share.note,
    note: share.note ?? "",

    expires_val: expireOptions[2],
    downloads_val: downloadOptions[0],
  };

  if (res.downloads) {
    res.downloads_val = {
      value: share.remain_downloads ?? 0,
      label: (share.remain_downloads ?? 0).toString(),
    };
  }

  if (share.expires != undefined) {
    const expires = dayjs(share.expires);
    const isExpired = expires.isBefore(dayjs());
    if (!isExpired) {
      res.expires = true;
      const secondsTtl = dayjs(share.expires).diff(dayjs(), "second");
      res.expires_val = {
        value: secondsTtl,
        label: Math.round(secondsTtl / 60) + " " + t("application:modals.minutes"),
      };
    } else {
      res.expires = false;
      res.keep_expire = !share.expired;
    }
  }

  return res;
};

const ShareDialog = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const theme = useTheme();

  const [loading, setLoading] = useState(false);
  const [setting, setSetting] = useState<ShareSetting>(initialSetting);
  const [options, setOptions] = useState(false);
  const [shareLink, setShareLink] = useState<string>("");
  const [includePassword, setIncludePassword] = useState(true);
  const shareLinkPassword = useMemo(() => {
    const start = shareLink.lastIndexOf("/s/");
    const shareLinkParts = shareLink.substring(start + 3).split("/");
    const password = shareLinkParts.length == 2 ? shareLinkParts[1] : undefined;
    return {
      shareLink: password ? shareLink.substring(0, shareLink.lastIndexOf("/")) : shareLink,
      password: password,
    } as ShareLinkPassword;
  }, [shareLink]);

  const open = useAppSelector((state) => state.globalState.shareLinkDialogOpen);
  const target = useAppSelector((state) => state.globalState.shareLinkDialogFile);
  const editTarget = useAppSelector((state) => state.globalState.shareLinkDialogShare);
  const changeAccess = (access: Record<string, number>) => {
    if (!loading) setSetting((s) => ({ ...s, access }));
  };

  useEffect(() => {
    if (open) {
      if (editTarget) {
        setSetting(shareToSetting(editTarget, t));
      } else {
        setSetting(initialSetting);
      }
      setOptions(false);
      setShareLink("");
      setIncludePassword(true);
    }
  }, [open]);

  const onClose = useCallback(() => {
    if (!loading) {
      dispatch(closeShareLinkDialog());
    }
  }, [dispatch, loading]);

  const onAccept = useCallback(
    async (e?: React.MouseEvent<HTMLElement>) => {
      if (e) {
        e.preventDefault();
      }

      if (!target || !validShareSettings(setting)) return;

      if (shareLink) {
        copyToClipboard(shareLink);
        return;
      }

      setLoading(true);
      try {
        const shareLink = await dispatch(
          createOrUpdateShareLink(FileManagerIndex.main, target, setting, editTarget?.id),
        );
        setShareLink(shareLink);
      } catch (e) {
      } finally {
        setLoading(false);
      }
    },
    [dispatch, target, shareLink, editTarget, setLoading, setting, setShareLink],
  );

  const finalShareLink = useMemo(() => {
    if (includePassword) {
      return shareLink;
    }
    return shareLink.substring(0, shareLink.lastIndexOf("/"));
  }, [includePassword, shareLink]);

  const finalShareLinkPassword = useMemo(() => {
    if (!includePassword) {
      return shareLink.substring(shareLink.lastIndexOf("/") + 1);
    }
    return undefined;
  }, [includePassword, shareLink]);

  return (
    <>
      <DraggableDialog
        title={t(`application:modals.${editTarget ? "edit" : "create"}ShareLink`)}
        showActions
        loading={loading}
        disabled={!validShareSettings(setting)}
        showCancel
        hideOk={!!shareLink}
        onAccept={onAccept}
        dialogProps={{
          className: "delighted-interactions",
          open: open ?? false,
          onClose: onClose,
          fullWidth: true,
          maxWidth: "xs",
          sx: {
            "& .MuiDialog-paper": {
              m: { xs: 2, sm: 4 },
              width: { xs: "calc(100% - 32px)", sm: "calc(100% - 64px)" },
              maxHeight: { xs: "calc(100% - 32px)", sm: "calc(100% - 64px)" },
            },
            "& .MuiDialogTitle-root": {
              px: { xs: 2, sm: 3 },
              py: { xs: 1.5, sm: 2 },
              gap: 1,
              fontWeight: 600,
              lineHeight: 1.4,
              overflowWrap: "anywhere",
              "& .MuiIconButton-root": { flexShrink: 0 },
            },
            "& .MuiDialogActions-root": {
              px: { xs: 2, sm: 3 },
              py: { xs: 1.5, sm: 2 },
              gap: 1,
              "& .MuiButton-root": { minHeight: 36, lineHeight: 1.5 },
            },
          },
        }}
        cancelText={shareLink ? t("common:close") : undefined}
        secondaryAction={
          shareLink ? (
            // @ts-ignore
            navigator.share && (
              <Tooltip title={t("application:modals.sendLink")}>
                <IconButton onClick={() => sendLink(target?.name ?? "", finalShareLink)}>
                  <Share />
                </IconButton>
              </Tooltip>
            )
          ) : (
            <Tooltip title={t(options ? "delighted.backToPermissions" : "delighted.shareOptions")}>
              <IconButton
                aria-label={t(options ? "delighted.backToPermissions" : "delighted.shareOptions")}
                onClick={() => setOptions((v) => !v)}
                disabled={loading || !validShareSettings(setting)}
              >
                {options ? <ArrowLeft /> : <SettingsOutlined />}
              </IconButton>
            </Tooltip>
          )
        }
      >
        <DialogContent sx={{ px: { xs: 2, sm: 3 }, pb: 0 }}>
          <AutoHeight>
            <SwitchTransition>
              <CSSTransition
                addEndListener={(node, done) => node.addEventListener("transitionend", done, false)}
                classNames="fade"
                key={shareLink || (options ? "options" : "access")}
              >
                <Box>
                  {!shareLink && !options && (
                    <>
                      <ShareAudience value={setting.access} onChange={changeAccess} disabled={loading} />
                      <Access single={target?.type === FileType.file} value={setting.access} change={changeAccess} />
                    </>
                  )}
                  {!shareLink && options && (
                    <ShareSettingContent
                      editing={!!editTarget}
                      onSettingChange={setSetting}
                      setting={setting}
                      file={target}
                    />
                  )}
                  {shareLink && (
                    <Stack spacing={1}>
                      <ShareAudience value={setting.access} />
                      <FilledTextField
                        variant={"filled"}
                        inputProps={{ readonly: true }}
                        label={t("modals.shareLink")}
                        fullWidth
                        value={finalShareLink ?? ""}
                        onFocus={(e) => e.target.select()}
                        slotProps={{
                          input: {
                            endAdornment: (
                              <IconButton
                                onClick={() => copyToClipboard(finalShareLink)}
                                size="small"
                                sx={{ marginRight: -1 }}
                              >
                                <CopyOutlined />
                              </IconButton>
                            ),
                          },
                        }}
                      />
                      {setting.note_enabled && setting.note?.trim() && (
                        <Box
                          sx={{
                            display: "flex",
                            alignItems: "center",
                            gap: 0.75,
                            px: 0.5,
                            color: "text.secondary",
                            minWidth: 0,
                          }}
                        >
                          <Tag sx={{ fontSize: 14, flexShrink: 0, opacity: 0.8 }} />
                          <Typography variant="caption" noWrap>
                            {setting.note.trim()}
                          </Typography>
                        </Box>
                      )}
                      {shareLinkPassword.password && (
                        <>
                          <Collapse in={!includePassword}>
                            <FilledTextField
                              variant={"filled"}
                              inputProps={{ readonly: true }}
                              label={t("modals.sharePassword")}
                              fullWidth
                              value={finalShareLinkPassword ?? ""}
                              onFocus={(e) => e.target.select()}
                              slotProps={{
                                input: {
                                  endAdornment: (
                                    <IconButton
                                      onClick={() => copyToClipboard(finalShareLinkPassword ?? "")}
                                      size="small"
                                      sx={{ marginRight: -1 }}
                                    >
                                      <CopyOutlined />
                                    </IconButton>
                                  ),
                                },
                              }}
                            />
                          </Collapse>
                          <SmallFormControlLabel
                            sx={{
                              mt: "0!important",
                            }}
                            control={
                              <Checkbox
                                disableRipple
                                sx={{
                                  pl: 0,
                                }}
                                size="small"
                                checked={includePassword}
                                onChange={() => {
                                  setIncludePassword(!includePassword);
                                }}
                              />
                            }
                            label={t("application:modals.includePasswordInShareLink")}
                          />
                        </>
                      )}
                    </Stack>
                  )}
                </Box>
              </CSSTransition>
            </SwitchTransition>
          </AutoHeight>
        </DialogContent>
      </DraggableDialog>
    </>
  );
};
export default ShareDialog;
