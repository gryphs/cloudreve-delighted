import { useContext } from "react";
import { FormControlLabel, MenuItem, Stack, Switch, TextField, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { SettingContext } from "../SettingWrapper";
import SettingForm from "../../../Pages/Setting/SettingForm";

export default function PaidShares() {
  const { t } = useTranslation();
  const { values, setSettings } = useContext(SettingContext);
  const enabled = values.stripe_enabled === "1";
  return (
    <SettingForm title={t("delighted.paidShare")} lgWidth={5}>
      <Stack spacing={2} sx={{ pt: 1.5 }}>
        <TextField
          size="small"
          type="number"
          label={t("delighted.sellerPercent")}
          value={values.share_seller_percent ?? "100"}
          slotProps={{ htmlInput: { min: 0, max: 100, step: 1 } }}
          required
          onChange={(e) => setSettings({ share_seller_percent: e.target.value })}
          helperText={t("delighted.sellerHelp")}
        />
        <FormControlLabel
          sx={{ mx: 0 }}
          control={<Switch checked={enabled} onChange={(_, v) => setSettings({ stripe_enabled: v ? "1" : "0" })} />}
          label={t("delighted.enableCheckout")}
        />
        {enabled && (
          <>
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
              {t("delighted.checkoutHelp")} <code>{location.origin}/api/v4/payment/stripe/webhook</code>
            </Typography>
            {["stripe_secret", "stripe_webhook"].map((key) => (
              <TextField
                key={key}
                type="password"
                size="small"
                autoComplete="new-password"
                label={t("delighted." + key)}
                helperText={t("delighted.blankSecret")}
                value={values[key] ?? ""}
                onChange={(e) => setSettings({ [key]: e.target.value })}
              />
            ))}
            <TextField
              size="small"
              select
              label={t("delighted.currency")}
              value={values.stripe_currency || "cny"}
              onChange={(e) => setSettings({ stripe_currency: e.target.value })}
            >
              {["cny", "usd", "hkd", "eur", "gbp"].map((c) => (
                <MenuItem key={c} value={c}>
                  {c.toUpperCase()}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              size="small"
              type="number"
              label={t("delighted.unit")}
              value={values.stripe_unit ?? "1"}
              slotProps={{ htmlInput: { min: 1, max: 99999999, step: 1 } }}
              required
              onChange={(e) => setSettings({ stripe_unit: e.target.value })}
              helperText={t("delighted.unitHelp")}
            />
          </>
        )}
      </Stack>
    </SettingForm>
  );
}
