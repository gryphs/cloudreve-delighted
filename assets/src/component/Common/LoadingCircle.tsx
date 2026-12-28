import { CircularProgress, circularProgressClasses, styled } from "@mui/material";
import type { CircularProgressProps } from "@mui/material";

const Circle = styled(CircularProgress)({
  display: "block",
  marginInline: "auto",
  position: "relative",
  "&::before": {
    content: '""',
    position: "absolute",
    inset: 0,
    border: "2px solid currentColor",
    borderRadius: "50%",
    opacity: 0.18,
  },
  [`& .${circularProgressClasses.circle}`]: { strokeLinecap: "round" },
  "@media (prefers-reduced-motion: reduce)": {
    [`&.${circularProgressClasses.indeterminate}`]: { animation: "none", transform: "rotate(-90deg)" },
    [`& .${circularProgressClasses.circle}`]: { transition: "none" },
    [`& .${circularProgressClasses.circleIndeterminate}`]: {
      animation: "none",
      strokeDasharray: "80px, 200px",
      strokeDashoffset: 0,
    },
  },
});

export default function LoadingCircle({ size = 24, ...props }: CircularProgressProps & { "aria-label": string }) {
  return <Circle size={size} thickness={4} {...props} />;
}
