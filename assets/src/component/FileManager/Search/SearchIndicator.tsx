import ClearRounded from "@mui/icons-material/ClearRounded";
import TuneRounded from "@mui/icons-material/TuneRounded";
import { Box, Button, IconButton, Stack, Tooltip } from "@mui/material";
import dayjs from "dayjs";
import type { TFunction } from "i18next";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { FileType } from "../../../api/explorer";
import { setSearchPopup } from "../../../redux/globalStateSlice";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import { clearSearch, navigateToPath } from "../../../redux/thunks/filemanager";
import { sizeToString } from "../../../util";
import {
  categoryLabels,
  Condition,
  ConditionType,
  currentPeriod,
  searchConditions,
  searchParams,
  searchPath,
} from "../../../util/search";
import type { SearchParam } from "../../../util/uri";
import { FileManagerIndex } from "../FileManager";
import { FmIndexContext } from "../FmIndexContext";

function range(lower: number | undefined, upper: number | undefined, format: (value: number) => string) {
  if (lower === undefined) return "≤ " + format(upper!);
  if (upper === undefined) return "≥ " + format(lower);
  return format(lower) + " – " + format(upper);
}

const time = (value: number) => dayjs.unix(value).format("YYYY-MM-DD HH:mm:ss");

function summary(condition: Condition, t: TFunction) {
  switch (condition.type) {
    case ConditionType.name:
      return condition.names!.join(" ");
    case ConditionType.category: {
      const match = Object.entries(categoryLabels).find(([key]) => key === condition.category);
      return match ? t(match[1]) : condition.category;
    }
    case ConditionType.type:
      return t(condition.file_type === FileType.file ? "fileManager.file" : "fileManager.folder");
    case ConditionType.modified: {
      const days = currentPeriod(searchParams([condition]));
      if (days === 1) return t("searchFilters.today");
      if (typeof days === "number") return t("searchFilters.lastDays", { num: days });
      return t("searchFilters.modified") + " · " + range(condition.updated_gte, condition.updated_lte, time);
    }
    case ConditionType.created:
      return t("fileManager.createDate") + " · " + range(condition.created_gte, condition.created_lte, time);
    case ConditionType.size:
      return t("navbar.fileSize") + " · " + range(condition.size_gte, condition.size_lte, sizeToString);
    case ConditionType.metadata:
      return (
        condition.metadata_key +
        (condition.metadata_value ? (condition.metadata_strong_match ? " = " : " ≈ ") + condition.metadata_value : "")
      );
    case ConditionType.tag:
      return t("fileManager.tags") + " · " + condition.tags!.join(", ");
  }
}

interface AppliedFiltersProps {
  params: SearchParam;
  onChange: (params: SearchParam) => void;
  advancedOnly?: boolean;
}

export function AppliedFilters({ params, onChange, advancedOnly }: AppliedFiltersProps) {
  const { t } = useTranslation();
  const conditions = searchConditions(params);
  const chips = conditions.flatMap((condition) => {
    const { type, names, tags } = condition;
    if (
      advancedOnly &&
      (type === ConditionType.name ||
        type === ConditionType.category ||
        type === ConditionType.type ||
        (type === ConditionType.modified && currentPeriod(params) !== "custom"))
    )
      return [];
    const others = conditions.filter((item) => item !== condition);
    const values = names ?? tags;
    if (values)
      return values.map((value, index) => {
        const field = names ? "names" : "tags";
        const rest = values.filter((_, i) => i !== index);
        return {
          label: summary({ ...condition, [field]: [value] }, t),
          remove: () => onChange(searchParams(rest.length ? [...others, { ...condition, [field]: rest }] : others)),
        };
      });
    return [{ label: summary(condition, t), remove: () => onChange(searchParams(others)) }];
  });
  if (params.name?.length && params.name_op_or) {
    chips.push({ label: t("searchFilters.matchAny"), remove: () => onChange({ ...params, name_op_or: false }) });
  }
  if (params.name?.length && !params.case_folding) {
    chips.push({ label: t("searchFilters.matchCase"), remove: () => onChange({ ...params, case_folding: true }) });
  }
  if (!chips.length) return null;
  return (
    <Stack direction="row" spacing={0.75} sx={{ minWidth: 0, overflowX: "auto", px: 0.25, py: 0.5 }}>
      {chips.map(({ label, remove }, index) => (
        <Tooltip key={index} title={label}>
          <Button
            size="small"
            variant="outlined"
            aria-label={t("searchFilters.remove") + " · " + label}
            onClick={remove}
            endIcon={<ClearRounded />}
            sx={{ flexShrink: 0, borderRadius: 4, textTransform: "none", maxWidth: 260 }}
          >
            <Box component="span" sx={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {label}
            </Box>
          </Button>
        </Tooltip>
      ))}
    </Stack>
  );
}

export function SearchIndicator() {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const index = useContext(FmIndexContext);
  const params = useAppSelector((state) => state.fileManager[index].search_params);
  const base = useAppSelector((state) => state.fileManager[index].pure_path);
  if (!params || !base) return null;
  const edit = t("searchFilters.edit");
  const clear = t("workspace.clearFilter");
  return (
    <Stack direction="row" alignItems="center" spacing={0.75} sx={{ px: { xs: 1, sm: 0 }, minWidth: 0 }}>
      {index === FileManagerIndex.main && (
        <>
          <Tooltip title={edit}>
            <IconButton aria-label={edit} onClick={() => dispatch(setSearchPopup(true))}>
              <TuneRounded fontSize="small" />
            </IconButton>
          </Tooltip>
          <AppliedFilters
            params={params}
            onChange={(params) => dispatch(navigateToPath(index, searchPath({ base, params })))}
          />
        </>
      )}
      <Tooltip title={clear}>
        <IconButton aria-label={clear} onClick={() => dispatch(clearSearch(index))}>
          <ClearRounded fontSize="small" />
        </IconButton>
      </Tooltip>
    </Stack>
  );
}
