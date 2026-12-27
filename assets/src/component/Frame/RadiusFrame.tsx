import { Box, styled } from "@mui/material";
import { slotShouldForwardProp } from "@mui/material/styles/styled";

export const RadiusFrame = styled(Box, {
  shouldForwardProp: (prop: string) => slotShouldForwardProp(prop) && prop !== "square" && prop !== "withBorder",
})<{
  withBorder?: boolean;
  square?: boolean;
}>(({ theme, withBorder, square }) => ({
  borderRadius: square ? 0 : theme.shape.borderRadius,
  backgroundColor: theme.palette.background.paper,
  border: withBorder ? `1px solid ${theme.palette.divider}` : "initial",
}));
