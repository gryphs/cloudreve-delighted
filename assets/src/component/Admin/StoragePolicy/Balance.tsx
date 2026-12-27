import Close from "@mui/icons-material/Close";
import { Box, Button, IconButton, Link, ListItemText, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import { getStoragePolicyList } from "../../../api/api";
import { StoragePolicy } from "../../../api/dashboard";
import { PolicyType } from "../../../api/explorer";
import { useAppDispatch } from "../../../redux/hooks";
import { DenseFilledTextField } from "../../Common/StyledComponents";
import SettingForm from "../../Pages/Setting/SettingForm";
import { NoMarginHelperText, SettingSection, SettingSectionContent } from "../Settings/Settings";
import type { AddWizardProps } from "./AddWizardDialog";

export function Balance({ policy, change }: { policy: StoragePolicy; change: (p: StoragePolicy) => void }) {
  const { t } = useTranslation("dashboard");
  const dispatch = useAppDispatch();
  const [options, setOptions] = useState<StoragePolicy[]>([]);
  useEffect(() => {
    let active = true;
    dispatch(getStoragePolicyList({ page: 1, page_size: 1000, order_by: "id", order_direction: "asc" }))
      .then(({ policies }) => {
        if (active) setOptions(policies.filter((p) => p.type !== PolicyType.load_balance));
      })
      .catch(() => {
        if (active) setOptions([]);
      });
    return () => {
      active = false;
    };
  }, [dispatch]);
  const rows = policy.settings?.children ?? [];
  const update = (children: typeof rows) => change({ ...policy, settings: { ...policy.settings, children } });
  const available = options.filter((p) => !rows.some((r) => r.id === p.id));
  const width = policy.id ? 5 : 12;
  return (
    <Stack spacing={4}>
      <SettingSection>
        <Typography variant="h6" gutterBottom>
          {t("policy.basicInfo")}
        </Typography>
        <SettingSectionContent>
          <SettingForm title={t("policy.name")} lgWidth={width}>
            <DenseFilledTextField
              required
              fullWidth
              value={policy.name}
              slotProps={{ htmlInput: { "aria-label": t("policy.name"), pattern: ".*\\S.*" } }}
              onChange={(e) => change({ ...policy, name: e.target.value })}
            />
            <NoMarginHelperText>{t("policy.policyName")}</NoMarginHelperText>
          </SettingForm>
        </SettingSectionContent>
      </SettingSection>
      <SettingSection>
        <Typography variant="h6" gutterBottom>
          {t("policy.childPolicy")}
        </Typography>
        <SettingSectionContent>
          <SettingForm lgWidth={width}>
            <Stack spacing={1.5}>
              <Typography variant="body2" color="text.secondary">
                {t("policy.loadBalanceDes")}
              </Typography>
              {rows.map(({ id, weight }, i) => {
                const child = options.find((o) => o.id === id);
                return (
                  <Stack
                    key={id}
                    direction="row"
                    spacing={1}
                    alignItems="center"
                    sx={{ p: 1, bgcolor: "action.hover", borderRadius: 1 }}
                  >
                    <ListItemText
                      sx={{ minWidth: 0, overflowWrap: "anywhere" }}
                      primary={
                        <Link
                          component={RouterLink}
                          to={"/admin/policy/" + id}
                          target="_blank"
                          rel="noopener noreferrer"
                          variant="body2"
                          underline="hover"
                        >
                          {child?.name ?? "#" + id}
                        </Link>
                      }
                      secondary={child && t("policy." + child.type)}
                    />
                    <TextField
                      type="number"
                      label={t("policy.weight")}
                      size="small"
                      sx={{ width: { xs: 90, sm: 110 }, flexShrink: 0 }}
                      required
                      slotProps={{ htmlInput: { min: 1, max: 1000000, step: 1 } }}
                      value={weight || ""}
                      onChange={(e) =>
                        update(rows.map((r, j) => (i === j ? { ...r, weight: Number(e.target.value) } : r)))
                      }
                    />
                    <IconButton
                      aria-label={t("policy.delete")}
                      size="small"
                      onClick={() => update(rows.filter((r) => r.id !== id))}
                    >
                      <Close fontSize="small" />
                    </IconButton>
                  </Stack>
                );
              })}
              <TextField
                select
                size="small"
                label={t("policy.addTargetPolicy")}
                value=""
                required={!rows.length}
                disabled={available.length === 0 || rows.length >= 100}
                onChange={(e) => update([...rows, { id: Number(e.target.value), weight: 1 }])}
              >
                {available.map((p) => (
                  <MenuItem key={p.id} value={p.id}>
                    {p.name}
                  </MenuItem>
                ))}
              </TextField>
            </Stack>
          </SettingForm>
        </SettingSectionContent>
      </SettingSection>
    </Stack>
  );
}

export function BalanceWizard({ onSubmit }: AddWizardProps) {
  const { t } = useTranslation("dashboard");
  const [policy, setPolicy] = useState<StoragePolicy>({
    id: 0,
    type: PolicyType.load_balance,
    name: t("policy.load_balance"),
    edges: {},
  });
  return (
    <Box
      component="form"
      onSubmit={(event) => {
        event.preventDefault();
        if (policy.settings?.children?.length) onSubmit(policy);
      }}
    >
      <Balance policy={policy} change={setPolicy} />
      <Box sx={{ display: "flex", justifyContent: "flex-end", mt: 3 }}>
        <Button type="submit" variant="contained" disabled={!policy.settings?.children?.length}>
          {t("common:ok")}
        </Button>
      </Box>
    </Box>
  );
}
