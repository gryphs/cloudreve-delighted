import StarRounded from "@mui/icons-material/StarRounded";
import { SxProps, Theme, Tooltip } from "@mui/material";
import { useTranslation } from "react-i18next";

export default function StarIndicator({ sx }: { sx?: SxProps<Theme> }) {
  const { t } = useTranslation();
  const label = t("workspace.starred");
  return (
    <Tooltip title={label}>
      <StarRounded titleAccess={label} color="warning" fontSize="small" sx={sx} />
    </Tooltip>
  );
}
