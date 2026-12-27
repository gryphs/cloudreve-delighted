import { Box, Button, IconButton, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { Close } from "@mui/icons-material";
import { useEffect, useState } from "react";
import { getStoragePolicyList } from "../../../api/api";
import { StoragePolicy } from "../../../api/dashboard";
import { PolicyType } from "../../../api/explorer";
import { useAppDispatch } from "../../../redux/hooks";
import type { AddWizardProps } from "./AddWizardDialog";

export function Balance({ policy, change }: { policy: StoragePolicy; change: (p: StoragePolicy) => void }) {
  const dispatch = useAppDispatch();
  const [options, setOptions] = useState<StoragePolicy[]>([]);
  useEffect(() => {
    dispatch(getStoragePolicyList({ page: 1, page_size: 1000, order_by: "id", order_direction: "asc" })).then((r) =>
      setOptions(r.policies.filter((p) => p.type !== PolicyType.load_balance)),
    );
  }, []);
  const rows = policy.settings?.children ?? [];
  const update = (children: typeof rows) => change({ ...policy, settings: { ...policy.settings, children } });
  return (
    <Stack spacing={2} maxWidth={520}>
      <Typography variant="h6">基本信息</Typography>
      <TextField
        required
        size="small"
        label="名称"
        value={policy.name}
        onChange={(e) => change({ ...policy, name: e.target.value })}
        helperText="内部显示名称，也会用于向用户展示。"
      />
      <Typography variant="h6">子存储策略</Typography>
      {rows.map(({ id, weight }, i) => (
        <Stack
          direction="row"
          spacing={1}
          alignItems="center"
          key={id}
          sx={{ p: 1, bgcolor: "action.hover", borderRadius: 2 }}
        >
          <Box flexGrow={1}>{options.find((o) => o.id === id)?.name ?? id}</Box>
          <TextField
            type="number"
            label="权重"
            size="small"
            sx={{ width: 110 }}
            required
            slotProps={{ htmlInput: { min: 1, max: 1000000 } }}
            value={weight}
            onChange={(e) => update(rows.map((r, j) => (i === j ? { ...r, weight: Number(e.target.value) } : r)))}
          />
          <IconButton onClick={() => update(rows.filter((r) => r.id !== id))}>
            <Close />
          </IconButton>
        </Stack>
      ))}
      <TextField
        select
        size="small"
        label="添加子存储策略"
        value=""
        onChange={(e) => update([...rows, { id: Number(e.target.value), weight: 1 }])}
      >
        {options
          .filter((p) => !rows.some((r) => r.id === p.id))
          .map((p) => (
            <MenuItem key={p.id} value={p.id}>
              {p.name}
            </MenuItem>
          ))}
      </TextField>
    </Stack>
  );
}
export function BalanceWizard({ onSubmit }: AddWizardProps) {
  const [p, set] = useState<StoragePolicy>({ id: 0, type: PolicyType.load_balance, name: "负载均衡", edges: {} });
  return (
    <Box
      component="form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(p);
      }}
    >
      <Balance policy={p} change={set} />
      <Button sx={{ mt: 2 }} type="submit" variant="contained" disabled={!p.settings?.children?.length}>
        确定
      </Button>
    </Box>
  );
}
