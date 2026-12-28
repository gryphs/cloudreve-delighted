import { Alert, Box, Stack, Typography } from "@mui/material";
import React, { memo, useContext, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { NavigatorCapability } from "../../../api/explorer.ts";
import { useAppSelector } from "../../../redux/hooks.ts";
import Boolset from "../../../util/boolset.ts";
import { Filesystem } from "../../../util/uri.ts";
import Nothing from "../../Common/Nothing.tsx";
import FolderLink from "../../Icons/FolderLink.tsx";
import { FileManagerIndex } from "../FileManager.tsx";
import { FmIndexContext } from "../FmIndexContext.tsx";
import PagePrompt from "../Pagination/PagePrompt";

interface EmptyFileListProps {
  [key: string]: any;
}

export const SearchLimitReached = () => {
  const { t } = useTranslation("application");
  return <Alert severity="warning">{t("fileManager.recursiveLimitReached")}</Alert>;
};

export const SharedWithMeEmpty = () => {
  const { t } = useTranslation("application");
  const main = useContext(FmIndexContext) === FileManagerIndex.main;

  return (
    <Stack className="delighted-enter" alignItems="center" spacing={1} textAlign="center">
      <FolderLink fontSize="large" color="action" />
      <Typography role="status">{t(main ? "workspace.emptyShortcuts" : "fileManager.shareWithMeEmpty")}</Typography>
    </Stack>
  );
};

const EmptyFileList = memo(
  React.forwardRef(({ ...rest }: EmptyFileListProps, ref) => {
    const { t } = useTranslation("application");
    const fmIndex = useContext(FmIndexContext);
    const currentFs = useAppSelector((state) => state.fileManager[fmIndex]?.current_fs);
    const search_params = useAppSelector((state) => state.fileManager[fmIndex]?.search_params);
    const pagePrompt = useAppSelector((state) => state.fileManager[fmIndex].pagePrompt);
    const recursion_limit_reached = useAppSelector((state) => state.fileManager[fmIndex].list?.recursion_limit_reached);
    const capability = useAppSelector((state) => state.fileManager[fmIndex].list?.props.capability);

    const canCreate = useMemo(() => {
      const bs = new Boolset(capability);
      return bs.enabled(NavigatorCapability.create_file);
    }, [capability]);

    return (
      <Box
        ref={ref}
        {...rest}
        className={["delighted-enter", rest.className].filter(Boolean).join(" ")}
        sx={{
          p: 2,
          height: "100%",
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          flexDirection: "column",
          ...rest.sx,
        }}
      >
        {pagePrompt ? (
          <PagePrompt />
        ) : currentFs === Filesystem.shared_with_me && !search_params ? (
          <SharedWithMeEmpty />
        ) : (
          <Nothing
            primary={search_params || !canCreate ? t("fileManager.nothingFound") : t("fileManager.dropFileHere")}
          />
        )}
        {recursion_limit_reached && <SearchLimitReached />}
      </Box>
    );
  }),
);

export default EmptyFileList;
