import { Box, Typography } from "@mui/material";
import LoadingCircle from "../../Common/LoadingCircle.tsx";

interface StepProgressProps {
  title: string;
  secondary?: string;
  progress: number;
  indeterminate?: boolean;
}

export default function StepProgress({ title, secondary, progress, indeterminate }: StepProgressProps) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
      <LoadingCircle
        aria-label={title}
        aria-valuetext={indeterminate ? undefined : secondary}
        variant={indeterminate ? "indeterminate" : "determinate"}
        value={Math.max(0, Math.min(100, progress))}
        size={20}
        sx={{ m: 0, flexShrink: 0 }}
      />
      <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1, flex: 1, minWidth: 0 }}>
        <Typography variant={"caption"} noWrap>
          {title}
        </Typography>
        {secondary && (
          <Typography noWrap variant="caption" color="text.secondary">
            {secondary}
          </Typography>
        )}
      </Box>
    </Box>
  );
}
