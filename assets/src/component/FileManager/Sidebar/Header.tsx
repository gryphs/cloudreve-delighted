import { Box, IconButton, Skeleton, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { FileResponse } from "../../../api/explorer.ts";
import { closeShareReadme, closeSidebar } from "../../../redux/globalStateSlice.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import Dismiss from "../../Icons/Dismiss.tsx";
import FileIcon from "../Explorer/FileIcon.tsx";

export interface HeaderProps {
  target: FileResponse | undefined | null;
  variant?: "readme";
}
const Header = ({ target, variant }: HeaderProps) => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation();
  return (
    <Box sx={{ display: "flex", p: 2 }}>
      {target !== null && <FileIcon sx={{ p: 0 }} loading={target == undefined} file={target} type={target?.type} />}
      {target !== null && (
        <Box sx={{ flexGrow: 1, ml: 1.5, minWidth: 0 }}>
          <Typography
            color="textPrimary"
            title={target?.name}
            sx={{
              overflowWrap: "anywhere",
              display: "-webkit-box",
              WebkitLineClamp: 3,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
            variant={"subtitle2"}
          >
            {target && target.name}
            {!target && <Skeleton variant={"text"} width={75} />}
          </Typography>
        </Box>
      )}
      <IconButton
        aria-label={t("common:close")}
        onClick={() => {
          dispatch(variant == "readme" ? closeShareReadme() : closeSidebar());
        }}
        sx={{
          ml: 1,
          placeSelf: "flex-start",
          position: "relative",
          top: "-4px",
        }}
        size={"small"}
      >
        <Dismiss fontSize={"small"} />
      </IconButton>
    </Box>
  );
};

export default Header;
