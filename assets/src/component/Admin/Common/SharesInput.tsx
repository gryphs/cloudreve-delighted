import { Autocomplete, TextField } from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getShareList } from "../../../api/api";
import { useAppDispatch } from "../../../redux/hooks";

export default function SharesInput({ ids, change }: { ids: number[]; change: (ids: number[]) => void }) {
  const { t } = useTranslation("dashboard");
  const dispatch = useAppDispatch();
  const [options, set] = useState<Record<number, string>>({});
  const [keyword, search] = useState("");
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      const list = /^\d+$/.test(keyword) ? [Number(keyword)] : ids;
      dispatch(
        getShareList({
          page: 1,
          page_size: 50,
          order_by: "id",
          order_direction: "desc",
          conditions: list.length ? { share_id: list.join(",") } : {},
        }),
      ).then((r) => {
        if (active)
          set((v) => ({
            ...v,
            ...Object.fromEntries(
              r.shares
                .filter((s) => !s.password && !s.props?.price && s.edges.file)
                .map((s) => [s.id, s.edges.file?.name]),
            ),
          }));
      });
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [keyword, ids, dispatch]);
  return (
    <Autocomplete
      multiple
      size="small"
      filterSelectedOptions
      options={Object.keys(options).map(Number)}
      value={ids}
      getOptionLabel={(id) => (options[id] ?? t("application:fileManager.share")) + " #" + id}
      onInputChange={(_, q) => search(q)}
      onChange={(_, v) => change(v)}
      renderInput={(params) => <TextField {...params} placeholder={t("settings.searchShare")} />}
    />
  );
}
