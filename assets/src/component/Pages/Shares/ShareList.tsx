import * as React from "react";
import { useCallback, useEffect, useState } from "react";
import { Box, Container, FormControl, Grid, ListItemText, SelectChangeEvent } from "@mui/material";
import { useTranslation } from "react-i18next";
import PageHeader from "../PageHeader.tsx";
import { getShares } from "../../../api/api.ts";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks.ts";
import Nothing from "../../Common/Nothing.tsx";
import SessionManager from "../../../session";
import { useWorkspacePage } from "../Workspace/useWorkspacePage.ts";
import ShareCard from "./ShareCard.tsx";
import { Share } from "../../../api/explorer.ts";
import { DenseSelect } from "../../Common/StyledComponents.tsx";
import { SquareMenuItem } from "../../FileManager/ContextMenu/ContextMenu.tsx";
import PageContainer from "../PageContainer.tsx";

const defaultPageSize = 50;

const ShareList = () => {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const [orderDirection, setOrderDirection] = useState("desc");
  const accountId = SessionManager.currentLoginOrNull()?.user.id ?? "";
  const fetchPage = useCallback(
    async (_query: string, token: string | undefined, signal: AbortSignal) => {
      const { shares, pagination } = await dispatch(
        getShares(
          {
            page_size: defaultPageSize,
            order_direction: orderDirection,
            next_page_token: token,
          },
          signal,
          accountId,
        ),
      );
      return { rows: shares, pagination };
    },
    [accountId, dispatch, orderDirection],
  );
  const {
    rows: shares,
    setRows: setShares,
    paging,
  } = useWorkspacePage<Share>(accountId, fetchPage, undefined, "", ["shares", "files"]);
  const { next: nextPageToken, refresh } = paging;
  const loading = paging.status === "loading";
  const lastUpdatedShare = useAppSelector((state) => state.globalState.lastUpdatedShare);

  useEffect(() => {
    if (!lastUpdatedShare) {
      return;
    }
    setShares((prev) =>
      prev.map((share) => (share.id === lastUpdatedShare.id ? { ...share, note: lastUpdatedShare.note } : share)),
    );
  }, [lastUpdatedShare]);

  const onShareDeleted = useCallback(
    (id: string) => {
      setShares((shares) => shares.filter((share) => share.id !== id));
    },
    [setShares],
  );

  const onSelectChange = useCallback(
    (e: SelectChangeEvent<unknown>) => {
      setOrderDirection(e.target.value as string);
      refresh();
    },
    [refresh, setOrderDirection],
  );

  return (
    <PageContainer>
      <Container maxWidth="lg">
        <PageHeader
          secondaryAction={
            <FormControl variant="outlined">
              <DenseSelect variant="outlined" value={orderDirection} onChange={onSelectChange}>
                <SquareMenuItem value={"desc"}>
                  <ListItemText
                    slotProps={{
                      primary: { variant: "body2" },
                    }}
                  >
                    {t("application:share.createdAtDesc")}
                  </ListItemText>
                </SquareMenuItem>
                <SquareMenuItem value={"asc"}>
                  <ListItemText
                    slotProps={{
                      primary: { variant: "body2" },
                    }}
                  >
                    {t("application:share.createdAtAsc")}
                  </ListItemText>
                </SquareMenuItem>
              </DenseSelect>
            </FormControl>
          }
          onRefresh={() => refresh()}
          loading={loading}
          title={t("application:navbar.myShare")}
        />

        <Grid container spacing={1}>
          {shares.map((share) => (
            <ShareCard share={share} key={share.id} onShareDeleted={onShareDeleted} />
          ))}
          {(nextPageToken != undefined || loading) && (
            <>
              {[...Array(4)].map((_, i) => (
                <ShareCard
                  onShareDeleted={onShareDeleted}
                  onLoad={i === 0 && nextPageToken && !loading ? paging.loadMore : undefined}
                  loading={true}
                  key={`placeholder-${nextPageToken ?? "first"}-${i}`}
                />
              ))}
            </>
          )}
        </Grid>

        {!loading && nextPageToken == undefined && shares.length == 0 && (
          <Box sx={{ p: 1, width: "100%", textAlign: "center" }}>
            <Nothing size={0.8} top={63} primary={t("setting.listEmpty")} />
          </Box>
        )}
      </Container>
    </PageContainer>
  );
};

export default ShareList;
