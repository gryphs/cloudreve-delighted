import SessionManager from "../session";
import { AppError, Code, defaultOpts, refreshToken, send, ThunkResponse } from "./request.ts";

interface TicketResponse {
  ticket?: string;
  refresh?: boolean;
}

export function getFileEventTicket(accountId: string, signal: AbortSignal): ThunkResponse<string | undefined> {
  return async (dispatch) => {
    const session = SessionManager.currentLoginOrNull();
    const request = () =>
      dispatch(
        send<TicketResponse>(
          "/file/events/ticket",
          { method: "POST", signal },
          { ...defaultOpts, accountId, background: true, bypassSnackbar: () => true },
        ),
      );
    try {
      let response = await request();
      if (response.refresh && !signal.aborted && session === SessionManager.currentLoginOrNull()) {
        await dispatch(refreshToken());
        if (!signal.aborted) response = await request();
      }
      return response.ticket;
    } catch (error) {
      // A disabled feature, older backend or revoked login must not enable
      // fallback reads. Network failures are retried by the connection.
      if (
        error instanceof AppError &&
        [40019, Code.PermissionDenied, Code.CredentialInvalid, Code.CodeLoginRequired, Code.NodeFound].includes(
          error.code,
        )
      )
        return;
      if ((error as { response?: { status?: number } })?.response?.status === 404) return;
      throw error;
    }
  };
}
