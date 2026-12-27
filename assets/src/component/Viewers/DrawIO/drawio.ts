import { FileResponse } from "../../../api/explorer.ts";
import { fileExtension } from "../../../util";
import i18next from "i18next";
import SessionManager from "../../../session";
import { saveDrawIO } from "../../../redux/thunks/viewer.ts";
import { AppDispatch } from "../../../redux/store.ts";
import { DrawIOViewerState } from "../../../redux/globalStateSlice.ts";
import { getFileInfo } from "../../../api/api.ts";

const defaultHost = "https://embed.diagrams.net";

export const generateIframeSrc = (
  host: string | undefined,
  file: FileResponse,
  readOnly: boolean,
  darkMode: boolean,
) => {
  const ext = fileExtension(file.name);
  const query = new URLSearchParams({
    embed: "1",
    embedRT: "1",
    configure: "1",
    libraries: "1",
    spin: "1",
    proto: "json",
    keepmodified: "1",
    p: "nxtcld",
    lang: i18next.t("fileManager.drawioLng"),
    dark: darkMode ? "1" : "0",
  });

  if (ext == "dwb") {
    query.set("ui", "sketch");
  }

  if (readOnly) {
    query.set("chrome", "0");
  }

  return (host ?? defaultHost) + "?" + query.toString();
};

export const handleRemoteInvoke = async (
  reply: (message: unknown) => void,
  msg: any,
  dispatch: AppDispatch,
  viewerState: DrawIOViewerState,
  writeable?: boolean,
  instanceId?: string,
) => {
  const respond = (resp?: unknown, error?: string) =>
    reply({
      action: "remoteInvokeResponse",
      msgMarkers: msg.msgMarkers,
      ...(error ? { error: { errResp: error } } : { resp }),
    });
  switch (msg.funtionName) {
    case "getCurrentUser":
      const currentUser = SessionManager.currentUser();
      respond([
        currentUser
          ? {
              displayName: currentUser.nickname,
              uid: currentUser.id,
            }
          : null,
      ]);
      break;
    case "saveFile":
      if (!writeable || typeof msg.functionArgs?.[2] !== "string") {
        respond(undefined, i18next.t("fileIdentity.unsaved"));
        return;
      }
      try {
        const res = await dispatch(saveDrawIO(msg.functionArgs[2], viewerState.file, false));
        if (res) {
          respond([
            {
              etag: res.primary_entity,
              size: res.size,
            },
          ]);
        } else respond(undefined, i18next.t("fileIdentity.unsaved"));
      } catch {
        respond(undefined, i18next.t("fileIdentity.unsaved"));
      }
      break;
    case "getFileInfo":
      try {
        const res = await dispatch(getFileInfo({ uri: viewerState.file.path }));
        if (res?.id === viewerState.file.id) {
          respond([
            {
              id: res.id,
              size: res.size,
              writeable,
              name: res.name,
              etag: res.primary_entity,
              versionEnabled: true,
              ver: 2,
              instanceId,
            },
          ]);
        } else respond(undefined, i18next.t("fileIdentity.changed"));
      } catch {
        respond(undefined, i18next.t("fileIdentity.changed"));
      }
      break;
  }
};
