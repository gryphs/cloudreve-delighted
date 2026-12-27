import { Stack, useMediaQuery, useTheme } from "@mui/material";
import Breadcrumb from "./Breadcrumb.tsx";
import Controls from "../Controls";
import { useContext } from "react";
import { FmIndexContext } from "../FmIndexContext";
import TopActions from "./TopActions.tsx";
import { RadiusFrame } from "../../Frame/RadiusFrame.tsx";
import TopActionsSecondary from "./TopActionsSecondary.tsx";
import { SearchIndicator } from "../Search/SearchIndicator.tsx";

const NavHeader = () => {
  const theme = useTheme();
  const fmIndex = useContext(FmIndexContext);
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  return (
    <Stack
      direction={"row"}
      spacing={isMobile ? 0.75 : 1}
      sx={{
        px: isMobile ? 1.5 : "initial",
      }}
    >
      <RadiusFrame
        sx={{
          flexGrow: 1,
          p: 0.5,
          overflow: "hidden",
          display: "flex",
        }}
        withBorder
      >
        <Breadcrumb />
        <SearchIndicator />
      </RadiusFrame>
      {!isMobile && (
        <RadiusFrame>
          <TopActionsSecondary />
        </RadiusFrame>
      )}
      {fmIndex === 0 && <Controls />}
      <RadiusFrame>
        <TopActions />
      </RadiusFrame>
    </Stack>
  );
};

export default NavHeader;
