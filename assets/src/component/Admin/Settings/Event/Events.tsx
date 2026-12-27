import { useContext } from "react";
import { FormControlLabel, Switch, Typography } from "@mui/material";
import { SettingContext } from "../SettingWrapper";
export default function Events() {
  const { values, setSettings } = useContext(SettingContext);
  return (
    <>
      <Typography variant="h6">操作日志</Typography>
      <FormControlLabel
        control={
          <Switch
            checked={values.audit_enabled === "1"}
            onChange={(e) => setSettings({ audit_enabled: e.target.checked ? "1" : "0" })}
          />
        }
        label="记录账号、文件和管理操作"
      />
      <Typography variant="body2" color="text.secondary">
        管理员可以查看请求来源和操作结果。文件所有者仅可查看对应文件的活动。
      </Typography>
    </>
  );
}
