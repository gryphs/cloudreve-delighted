import LinkRounded from "@mui/icons-material/LinkRounded";
import LockOutlined from "@mui/icons-material/LockOutlined";
import { Box, Button, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { AccessRules, restrictToRecipients, shareAudience } from "../../../../util/shareAccess";

interface ShareAudienceProps {
  value?: AccessRules;
  onChange?: (rules: AccessRules) => void;
  disabled?: boolean;
}

export default function ShareAudience({ value, onChange, disabled }: ShareAudienceProps) {
  const { t } = useTranslation();
  const audience = shareAudience(value);
  const restricted = audience === "allowSelected" || audience === "ownerOnly";

  return (
    <Stack direction="row" gap={1} alignItems="flex-start" mb={onChange ? 1.5 : 0} sx={{ overflowWrap: "anywhere" }}>
      {restricted ? <LockOutlined color="action" fontSize="small" /> : <LinkRounded color="action" fontSize="small" />}
      <Box minWidth={0}>
        <Typography role="status" variant="body2" fontWeight={500}>
          {t(`workspace.${audience}`)}
        </Typography>
        <Typography component="p" variant="caption" color="text.secondary">
          {t("workspace.accessHint")}
        </Typography>
        {onChange && !restricted && (
          <Button
            variant="outlined"
            size="small"
            sx={{ mt: 1, textTransform: "none" }}
            disabled={disabled}
            onClick={() => onChange(restrictToRecipients(value))}
          >
            {t("workspace.restrict")}
          </Button>
        )}
      </Box>
    </Stack>
  );
}
