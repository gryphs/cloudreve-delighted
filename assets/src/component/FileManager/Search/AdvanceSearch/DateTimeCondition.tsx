import { Stack } from "@mui/material";
import { DateTimePicker, LocalizationProvider } from "@mui/x-date-pickers";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import dayjs from "dayjs";
import { useTranslation } from "react-i18next";
import type { Condition } from "../../../../util/search";

interface DateTimeConditionProps {
  condition: Condition;
  onChange: (condition: Condition) => void;
  field: "created" | "updated";
}

export const DateTimeCondition = ({ condition, onChange, field }: DateTimeConditionProps) => {
  const { t } = useTranslation();
  return (
    <LocalizationProvider dateAdapter={AdapterDayjs}>
      <Stack gap={1.5} pt={0.5}>
        {(["gte", "lte"] as const).map((suffix) => {
          const key = `${field}_${suffix}` as const;
          const timestamp = condition[key];
          return (
            <DateTimePicker
              key={key}
              label={t(suffix === "gte" ? "navbar.notBefore" : "navbar.notAfter")}
              value={timestamp === undefined ? null : dayjs.unix(timestamp)}
              views={["year", "month", "day", "hours", "minutes", "seconds"]}
              slotProps={{ field: { clearable: true }, textField: { size: "small" } }}
              onChange={(value) => onChange({ ...condition, [key]: value?.unix() })}
            />
          );
        })}
      </Stack>
    </LocalizationProvider>
  );
};
