import i18next from "i18next";
import { enqueueSnackbar } from "notistack";
import { getUserInfo, sendSignout } from "../../api/api.ts";
import { LoginResponse, User } from "../../api/user.ts";
import { DefaultCloseAction } from "../../component/Common/Snackbar/snackbar.tsx";
import { router } from "../../router";
import SessionManager, { UserSettings } from "../../session";
import { refreshTimeZone } from "../../util/datetime.ts";
import { clearSessionCache, resetFileManager } from "../fileManagerSlice.ts";
import {
  closeDesktopMountSetupDialog,
  invalidateShareInfo,
  closeLockConflictDialog,
  closeMusicPlayer,
  closePathSelectionDialog,
  closeSidebar,
  closeVersionControlDialog,
  resetDialogs,
  setDarkMode,
  setDrawerWidth,
  setPolicyOptionCache,
  setPreferredTheme,
  setSearchPopup,
  setUserInfoCache,
} from "../globalStateSlice.ts";
import { AppThunk } from "../store.ts";
import {
  cancelSaveDialogs,
  deleteDialogPromisePool,
  generalDialogPromisePool,
  pathSelectionDialogPromisePool,
} from "./dialog";
import { longRunningTaskWithSnackbar } from "./file.ts";
import { updateSiteConfig } from "./site.ts";

export function refreshUserSession(session: LoginResponse, redirect: string | null): AppThunk {
  return async (dispatch, _getState) => {
    dispatch(setTargetSession(session));
    dispatch(updateSiteConfig());

    if (redirect) {
      router.navigate(redirect);
    } else {
      router.navigate("/home");
    }
  };
}

export function setTargetSession(session: LoginResponse): AppThunk {
  return async (dispatch, getState) => {
    const { fileManager, globalState } = getState();
    const deletion = fileManager[0].deleteFileModalPromiseId;
    if (deletion) deleteDialogPromisePool[deletion]?.reject("cancel");
    if (globalState.pathSelectDialogVariant === "restore" && globalState.pathSelectPromiseId) {
      pathSelectionDialogPromisePool[globalState.pathSelectPromiseId]?.resolve();
      dispatch(closePathSelectionDialog());
    }
    if (globalState.lockConflictDialogOpen && globalState.lockConflictPromiseId) {
      generalDialogPromisePool[globalState.lockConflictPromiseId]?.reject("cancel");
      dispatch(closeLockConflictDialog());
    }
    cancelSaveDialogs();
    dispatch(resetDialogs());
    SessionManager.upsert(session);
    dispatch(setPreferredTheme(session.user.preferred_theme ?? ""));
    if (session.user.language) {
      i18next.changeLanguage(session.user.language);
    }
    dispatch(setDrawerWidth(SessionManager.getWithFallback(UserSettings.DrawerWidth)));
    dispatch(setDarkMode(SessionManager.get(UserSettings.PreferredDarkMode)));
    dispatch(invalidateShareInfo());
    dispatch(setPolicyOptionCache());
    dispatch(closeSidebar());
    dispatch(closeVersionControlDialog());
    dispatch(setSearchPopup(false));
    dispatch(clearSessionCache({ index: 0, value: undefined }));
    dispatch(clearSessionCache({ index: 1, value: undefined }));
    dispatch(resetFileManager(1));
    refreshTimeZone();
  };
}

export function loadUserInfo(uid: string): AppThunk<Promise<User>> {
  return async (dispatch, getState) => {
    const userInfoCache = getState().globalState.userInfoCache;
    if (userInfoCache[uid]) {
      return userInfoCache[uid];
    }

    const user = await dispatch(getUserInfo(uid));
    dispatch(setUserInfoCache([uid, user]));
    return user;
  };
}

export function signout(): AppThunk<void> {
  return async (dispatch, _getState) => {
    const current = SessionManager.currentLoginOrNull();
    if (!current) {
      return;
    }

    await longRunningTaskWithSnackbar(
      dispatch(sendSignout({ refresh_token: current.token.refresh_token })),
      "application:login.signingOut",
    );

    dispatch(closeMusicPlayer());
    SessionManager.signOutCurrent();
    dispatch(invalidateShareInfo());
    dispatch(updateSiteConfig());
    router.navigate("/session");
  };
}

export function openDesktopCallback(code: string, state: string, displayName?: string, path?: string): AppThunk<void> {
  return async (dispatch, _getState) => {
    // Only add params if they are defined, to avoid undefined values in URLSearchParams
    const params: Record<string, string> = {
      state,
      code,
      user_id: SessionManager.currentLoginOrNull()?.user.id ?? "",
    };
    if (path !== undefined) {
      params["path"] = path;
    }
    if (displayName !== undefined) {
      params["name"] = displayName;
    }

    const search = new URLSearchParams(params);
    window.location.href = `cloudreve://mount?${search.toString()}`;
    dispatch(closeDesktopMountSetupDialog());
    enqueueSnackbar({
      message: i18next.t("fileManager.continueInDesktop"),
      variant: "default",
      action: DefaultCloseAction,
    });
  };
}
