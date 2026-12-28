import QrCode2Rounded from "@mui/icons-material/QrCode2Rounded";
import { Box, Stack, Typography } from "@mui/material";
import { QRCodeSVG } from "qrcode.react";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useAppSelector } from "../../../redux/hooks.ts";
import SessionManager from "../../../session";
import { SecondaryButton } from "../../Common/StyledComponents.tsx";

const AppPromotion = () => {
  const title = useAppSelector((state) => state.siteConfig.basic.config.title);
  const { t } = useTranslation();
  const [showQr, setShowQr] = useState(false);
  const token = showQr ? SessionManager.currentLoginOrNull()?.token?.refresh_token : undefined;

  return (
    <Stack className="delighted-enter delighted-interactions" spacing={2} alignItems="flex-start" sx={{ px: 2, py: 4 }}>
      <Typography variant="h4" component="h1" fontWeight={700}>
        <Trans i18nKey="setting.connectByiOS" values={{ title }} components={[<strong key={0} />]} />
      </Typography>
      <Box
        component="a"
        href="https://apps.apple.com/us/app/cloudreve/id1619480823"
        target="_blank"
        rel="noopener noreferrer"
        className="delighted-surface"
      >
        <Box
          component="img"
          src="/static/img/appstore.svg"
          alt={t("setting.downloadOurApp")}
          sx={{ display: "block" }}
        />
      </Box>
      <Box
        id="app-pairing-qr"
        sx={{
          display: "grid",
          placeItems: "center",
          width: 200,
          height: 200,
          bgcolor: "action.hover",
          borderRadius: 2,
        }}
      >
        {token ? (
          <QRCodeSVG
            className="delighted-enter"
            aria-label={t("setting.fillInEndpoint")}
            marginSize={4}
            size={200}
            value={`${window.location.origin}/login?refresh_token=${token}`}
          />
        ) : (
          <QrCode2Rounded color="action" sx={{ fontSize: 64 }} />
        )}
      </Box>
      <SecondaryButton
        variant="outlined"
        aria-controls="app-pairing-qr"
        aria-expanded={showQr}
        onClick={() => setShowQr(!showQr)}
      >
        {t(showQr ? "common:close" : "setting.shoeQr")}
      </SecondaryButton>
    </Stack>
  );
};

export default AppPromotion;
