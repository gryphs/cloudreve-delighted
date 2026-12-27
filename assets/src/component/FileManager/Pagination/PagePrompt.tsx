import { Button, Stack, Typography } from "@mui/material";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import { navigateReconcile } from "../../../redux/thunks/filemanager";
import { FmIndexContext } from "../FmIndexContext";

export function useAutoPagination(index: number) {
  return useAppSelector((state) => {
    const manager = state.fileManager[index];
    return manager.pagePrompt ? undefined : manager.list?.pagination;
  });
}

export default function PagePrompt() {
  const { t } = useTranslation();
  const index = useContext(FmIndexContext);
  const dispatch = useAppDispatch();
  const prompt = useAppSelector((state) => state.fileManager[index].pagePrompt);
  if (!prompt) return null;
  const retry = prompt === "retry";
  return (
    <Stack
      direction="row"
      justifyContent="center"
      flexWrap="wrap"
      alignItems="center"
      px={1.5}
      py={1}
      gap={1}
      textAlign="center"
      aria-busy={prompt === "loading"}
    >
      <Typography variant="body2" role="status" color={retry ? "error" : "text.secondary"}>
        {t(retry ? "fileManager.listError" : "searchFilters.morePages")}
      </Typography>
      <Button
        variant="outlined"
        disabled={prompt === "loading"}
        onClick={() => dispatch(navigateReconcile(index, { next_page: true, manual: true }))}
        sx={{ textTransform: "none" }}
      >
        {t(retry ? "uploader.retry" : "navbar.loadMore")}
      </Button>
    </Stack>
  );
}
