import { Box, FormControl, InputLabel, MenuItem, Select } from "@mui/material";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { FileType } from "../../../api/explorer";
import {
  categoryLabels,
  currentPeriod,
  modifiedPeriod,
  periods,
  SearchDraft,
  searchScopes,
} from "../../../util/search";

type Option = { value: string; label: string };
interface SelectProps {
  label: string;
  options: Option[];
  value: string;
  onChange: (value: string) => void;
  optional?: boolean;
}

function FilterSelect({ label, options, value, onChange, optional }: SelectProps) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <FormControl size="small" fullWidth sx={{ minWidth: 0 }}>
      <InputLabel shrink id={id}>
        {label}
      </InputLabel>
      <Select
        labelId={id}
        label={label}
        value={value}
        notched
        displayEmpty
        onChange={(event) => onChange(event.target.value)}
        sx={{ fontSize: "0.875rem", "& .MuiSelect-select": { overflow: "hidden", textOverflow: "ellipsis" } }}
      >
        {optional && <MenuItem value="">{t("searchFilters.any")}</MenuItem>}
        {options.map((option) => (
          <MenuItem
            key={option.value}
            value={option.value}
            sx={{ maxWidth: "90vw", whiteSpace: "normal", overflowWrap: "anywhere" }}
          >
            {option.label}
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  );
}

export function CategoryFilter({ value, onChange }: Pick<SelectProps, "value" | "onChange">) {
  const { t } = useTranslation();
  const options = Object.entries(categoryLabels).map(([value, key]) => ({ value, label: t(key) }));
  if (value && !options.some((option) => option.value === value)) options.push({ value, label: value });
  return (
    <FilterSelect optional label={t("searchFilters.category")} options={options} value={value} onChange={onChange} />
  );
}

interface SearchFiltersProps {
  scopes: ReturnType<typeof searchScopes>;
  draft: SearchDraft;
  onChange: (next: SearchDraft) => void;
}

export default function SearchFilters({ scopes, draft, onChange }: SearchFiltersProps) {
  const { t } = useTranslation();
  const { base, params } = draft;
  const period = currentPeriod(params);
  const ranges = periods.map((days) => ({
    value: String(days),
    label: days === 1 ? t("searchFilters.today") : t("searchFilters.lastDays", { num: days }),
  }));
  if (period === "custom") ranges.push({ value: period, label: t("searchFilters.custom") });
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: { xs: "repeat(2, minmax(0, 1fr))", sm: "repeat(4, minmax(0, 1fr))" },
        gap: 1.5,
      }}
    >
      <FilterSelect
        label={t("searchFilters.location")}
        options={scopes.map((scope, index) => ({
          value: String(index),
          label: scope.folder ? t(scope.label) + " · " + scope.folder : t(scope.label),
        }))}
        value={String(scopes.findIndex((scope) => scope.base === base))}
        onChange={(value) => onChange({ base: scopes[Number(value)].base, params })}
      />
      <CategoryFilter
        value={params.category ?? ""}
        onChange={(value) => onChange({ base, params: { ...params, category: value || undefined } })}
      />
      <FilterSelect
        optional
        label={t("navbar.fileType")}
        options={[
          { value: "file", label: t("fileManager.file") },
          { value: "folder", label: t("fileManager.folder") },
        ]}
        value={params.type === undefined ? "" : params.type === FileType.file ? "file" : "folder"}
        onChange={(value) =>
          onChange({
            base,
            params: {
              ...params,
              type: value === "" ? undefined : value === "file" ? FileType.file : FileType.folder,
            },
          })
        }
      />
      <FilterSelect
        optional
        label={t("searchFilters.modified")}
        options={ranges}
        value={String(period)}
        onChange={(value) => {
          if (value === "custom") return;
          const { updated_at_gte, updated_at_lte, ...rest } = params;
          onChange({ base, params: value ? { ...rest, ...modifiedPeriod(Number(value)) } : rest });
        }}
      />
    </Box>
  );
}
