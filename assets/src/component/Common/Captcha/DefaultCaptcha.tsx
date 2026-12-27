import { Box, ButtonBase, InputAdornment, Skeleton, TextField } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCaptcha } from "../../../api/api.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import { CaptchaParams } from "./Captcha.tsx";

export interface DefaultCaptchaProps {
  onStateChange: (state: CaptchaParams) => void;
  generation: number;
  noLabel?: boolean;
}

const DefaultCaptcha = ({ onStateChange, generation, noLabel, ...rest }: DefaultCaptchaProps) => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();

  const [captcha, setCaptcha] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [captchaData, setCaptchaData] = useState<string>();
  const [failed, setFailed] = useState(false);
  const request = useRef(0);

  const isFirstMount = useRef(true);
  const inputRef = useRef<HTMLInputElement>(null);

  const refreshCaptcha = async (resetInput = false) => {
    const id = ++request.current;
    setFailed(false);
    setCaptchaData(undefined);
    setSessionId("");
    if (resetInput) setCaptcha("");

    try {
      const captchaResponse = await dispatch(getCaptcha());
      if (id !== request.current) return;
      setCaptchaData(captchaResponse.image);
      setSessionId(captchaResponse.ticket);
      if (resetInput) inputRef.current?.focus();
    } catch {
      if (id === request.current) setFailed(true);
    }
  };

  useEffect(() => {
    refreshCaptcha(!isFirstMount.current);
    isFirstMount.current = false;
    return () => {
      request.current++;
    };
  }, [generation]);

  useEffect(() => {
    onStateChange({ captcha, ticket: sessionId });
  }, [captcha, sessionId]);

  return (
    <TextField
      id="captcha"
      inputRef={inputRef}
      sx={{
        "& .MuiOutlinedInput-root": {
          pr: 0.5,
        },
      }}
      variant={"outlined"}
      label={noLabel ? undefined : t("login.captcha")}
      onChange={(e) => setCaptcha(e.target.value)}
      value={captcha}
      autoComplete="off"
      {...rest}
      slotProps={{
        input: {
          endAdornment: (
            <InputAdornment position={"end"} sx={{ maxWidth: "60%" }}>
              <ButtonBase
                type="button"
                disabled={!captchaData && !failed}
                aria-label={t("login.clickToRefresh")}
                onClick={() => refreshCaptcha(true)}
                sx={{
                  maxWidth: "100%",
                  height: 48,
                  color: "primary.main",
                  typography: "body2",
                }}
                title={t("login.clickToRefresh")}
              >
                {failed && t("login.clickToRefresh")}
                {!failed && !captchaData && (
                  <Skeleton
                    animation={"wave"}
                    sx={{
                      maxWidth: "100%",
                      borderRadius: (theme) => `${theme.shape.borderRadius}px`,
                    }}
                    variant="rounded"
                    width={192}
                    height={48}
                  />
                )}
                {captchaData && (
                  <Box
                    component={"img"}
                    sx={{
                      borderRadius: (theme) => `${theme.shape.borderRadius}px`,
                      height: "auto",
                      maxHeight: 48,
                      maxWidth: "100%",
                    }}
                    src={captchaData}
                    alt="captcha"
                  />
                )}
              </ButtonBase>
            </InputAdornment>
          ),
        },

        htmlInput: {
          name: "captcha",
          "aria-label": noLabel ? t("login.captcha") : undefined,
        },
      }}
    />
  );
};

export default DefaultCaptcha;
