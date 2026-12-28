import { useTranslation } from "react-i18next";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import ViewerDialog, { ViewerLoading } from "../ViewerDialog.tsx";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { closeDrawIOViewer } from "../../../redux/globalStateSlice.ts";
import { Box, ListItemText, Menu, useTheme } from "@mui/material";
import useActionDisplayOpt, { canUpdate } from "../../FileManager/ContextMenu/useActionDisplayOpt.ts";
import { SquareMenuItem } from "../../FileManager/ContextMenu/ContextMenu.tsx";
import { generateIframeSrc, handleRemoteInvoke } from "./drawio.ts";
import { getEntityContent } from "../../../redux/thunks/file.ts";
import { saveDrawIO } from "../../../redux/thunks/viewer.ts";
import dayjs from "dayjs";
import { formatLocalTime } from "../../../util/datetime.ts";

const DrawIOViewer = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const theme = useTheme();
  const viewerState = useAppSelector((state) => state.globalState.drawIOViewer);
  const latest = useRef(viewerState);
  latest.current = viewerState;
  const instanceID = useAppSelector((state) => state.siteConfig.basic.config.instance_id);

  const displayOpt = useActionDisplayOpt(viewerState?.file ? [viewerState?.file] : []);
  const supportUpdate = useRef(false);
  const [loading, setLoading] = useState(false);
  const [src, setSrc] = useState("");
  const [loaded, setLoaded] = useState(false);
  const pp = useRef<HTMLIFrameElement | undefined>();
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);

  useEffect(() => {
    if (!viewerState?.open) {
      setSrc("");
      return;
    }

    setLoaded(false);
    setLoading(false);
    supportUpdate.current = canUpdate(displayOpt) && !viewerState?.version;
    const src = generateIframeSrc(
      viewerState.host,
      viewerState.file,
      !supportUpdate.current,
      theme.palette.mode == "dark",
    );
    setSrc(src);
    window.addEventListener("message", handlePostMessage, false);
    return () => {
      window.removeEventListener("message", handlePostMessage, false);
    };
  }, [viewerState?.open, viewerState?.editSession?.id]);

  const handlePostMessage = async (e: MessageEvent) => {
    const viewerState = latest.current;
    const frame = pp.current;
    const target = frame?.contentWindow;
    if (!viewerState?.open || !target || e.source !== target || e.origin !== new URL(frame.src).origin) return;
    const current = () =>
      pp.current === frame && latest.current?.open && latest.current.editSession === viewerState.editSession;
    const reply = (message: unknown) => {
      if (current()) target.postMessage(JSON.stringify(message), e.origin);
    };
    let msg;
    try {
      msg = JSON.parse(e.data);
    } catch (e) {
      return;
    }

    if (!msg || typeof msg !== "object") return;

    switch (msg.event) {
      case "exit":
        onClose();
        break;
      case "configure":
        reply({ action: "configure", config: {} });
        break;
      case "remoteInvoke":
        await handleRemoteInvoke(reply, msg, dispatch, viewerState, supportUpdate.current, instanceID);
        break;
      case "save":
        if (!supportUpdate.current || typeof msg.xml !== "string") return;
        setLoading(true);
        try {
          const saved = await dispatch(saveDrawIO(msg.xml, viewerState.file, false));
          reply({
            action: "status",
            message: saved
              ? t("fileManager.saveSuccess", { time: formatLocalTime(dayjs()) })
              : t("fileIdentity.unsaved"),
            modified: !saved,
          });
        } finally {
          if (current()) setLoading(false);
        }
        break;

      case "init":
        try {
          const content = await dispatch(
            getEntityContent(viewerState.file, viewerState.version ?? viewerState.file.primary_entity),
          );
          const contentStr = new TextDecoder().decode(content);
          reply({
            action: "load",
            autosave: supportUpdate.current,
            title: viewerState.file.name,
            xml: contentStr,
            desc: {
              xml: contentStr,
              id: viewerState.file.id,
              size: content.byteLength,
              etag: viewerState.file.primary_entity,
              writeable: supportUpdate.current,
              name: viewerState.file.name,
              versionEnabled: true,
              ver: 2,
              instanceId: instanceID ?? "",
            },
            disableAutoSave: !supportUpdate.current,
          });
          if (supportUpdate.current) {
            reply({ action: "remoteInvokeReady" });
          }
        } catch (e) {
          if (current()) onClose();
        }
        break;
    }
  };

  const onClose = useCallback(() => {
    dispatch(closeDrawIOViewer());
  }, [dispatch]);

  const openMore = useCallback(
    (e: React.MouseEvent<any>) => {
      setAnchorEl(e.currentTarget);
    },
    [dispatch],
  );

  const handleIframeOnload = useCallback((e: React.SyntheticEvent<HTMLIFrameElement>) => {
    setLoaded(true);
    pp.current = e.currentTarget;
  }, []);

  return (
    <ViewerDialog
      file={viewerState?.file}
      loading={loading}
      readOnly={!supportUpdate.current}
      fullScreenToggle
      dialogProps={{
        className: "delighted-interactions",
        open: !!(viewerState && viewerState.open),
        onClose: onClose,
        fullWidth: true,
        maxWidth: "lg",
      }}
    >
      <Menu
        className="delighted-interactions"
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={() => setAnchorEl(null)}
        slotProps={{
          paper: {
            sx: {
              minWidth: 150,
            },
          },
        }}
      >
        <SquareMenuItem dense>
          <ListItemText>{t("modals.saveAs")}</ListItemText>
        </SquareMenuItem>
      </Menu>
      {(!loaded || !src) && <ViewerLoading />}
      {src && (
        <Box
          key={viewerState?.editSession?.id}
          ref={pp}
          onLoad={handleIframeOnload}
          src={src}
          component={"iframe"}
          allow="clipboard-read; clipboard-write"
          sx={{
            width: "100%",
            height: loaded ? "100%" : 0,
            border: "none",
            minHeight: loaded ? "calc(100vh - 200px)" : 0,
            visibility: loaded ? "visible" : "hidden",
          }}
        />
      )}
    </ViewerDialog>
  );
};

export default DrawIOViewer;
