import Description from "@mui/icons-material/Description";
import {
  alpha,
  Box,
  Chip,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  Stack,
  Typography,
  useTheme,
} from "@mui/material";
import { useTranslation } from "react-i18next";
import { AppRegistration } from "../../../../api/user.ts";
import SessionManager from "../../../../session";
import CloudOff from "../../../Icons/CloudOff.tsx";
import CubeSync from "../../../Icons/CubeSync.tsx";
import Currency from "../../../Icons/Currency.tsx";
import FolderOutlined from "../../../Icons/FolderOutlined.tsx";
import LockClosedOutlined from "../../../Icons/LockClosedOutlined.tsx";
import PersonOutlined from "../../../Icons/PersonOutlined.tsx";
import PhoneLaptopOutlined from "../../../Icons/PhoneLaptopOutlined.tsx";
import ShareOutlined from "../../../Icons/ShareOutlined.tsx";
import WrenchSettings from "../../../Icons/WrenchSettings.tsx";
import { Control } from "../Signin/SignIn.tsx";

// Scope labels and icons
interface ScopeInfo {
  name: string;
  icon: React.ElementType;
}

const scopeDefinitions: Record<string, ScopeInfo> = {
  // Profile-related scopes
  profile: {
    name: "oauth.scope.profile",
    icon: PersonOutlined,
  },
  email: {
    name: "oauth.scope.profile",
    icon: PersonOutlined,
  },
  "UserInfo.Read": {
    name: "oauth.scope.profile",
    icon: PersonOutlined,
  },

  // Offline access
  offline_access: {
    name: "oauth.scope.offlineAccess",
    icon: CloudOff,
  },

  // Security scopes
  "UserSecurityInfo.Read": {
    name: "oauth.scope.userSecurityInfo",
    icon: LockClosedOutlined,
  },

  // Workflow scopes
  "Workflow.Read": {
    name: "navbar.taskQueue",
    icon: CubeSync,
  },

  // Admin scopes
  "Admin.Read": {
    name: "oauth.scope.admin",
    icon: WrenchSettings,
  },

  // File scopes
  "Files.Read": {
    name: "oauth.scope.files",
    icon: FolderOutlined,
  },

  // Share scopes
  "Shares.Read": {
    name: "oauth.scope.shares",
    icon: ShareOutlined,
  },

  // Finance scopes
  "Finance.Read": {
    name: "setting.finance",
    icon: Currency,
  },

  // WebDAV scopes
  "DavAccount.Read": {
    name: "oauth.scope.davAccount",
    icon: PhoneLaptopOutlined,
  },
};

// Hidden scopes that should not be displayed
const hiddenScopes = ["openid"];

// Profile-related scopes that should be merged into one
const profileScopes = ["profile", "email", "UserInfo.Read", "UserInfo.Write"];

// Merge Read/Write scopes and profile scopes for display
const getMergedScopes = (scopes: string[]): { scope: string; accessLevel: "readonly" | "readwrite" | null }[] => {
  const result: { scope: string; accessLevel: "readonly" | "readwrite" | null }[] = [];
  const processed = new Set<string>();

  // Check if any profile scope exists and add it first
  const hasProfileScope = scopes.some((s) => profileScopes.includes(s));
  if (hasProfileScope) {
    // Check if UserInfo.Write exists to determine access level
    const hasUserInfoWrite = scopes.includes("UserInfo.Write");
    const hasUserInfoRead = scopes.includes("UserInfo.Read");
    let accessLevel: "readonly" | "readwrite" | null = null;
    if (hasUserInfoRead || hasUserInfoWrite) {
      accessLevel = hasUserInfoWrite ? "readwrite" : "readonly";
    }
    result.push({ scope: "profile", accessLevel });
    profileScopes.forEach((s) => processed.add(s));
  }

  for (const scope of scopes) {
    if (hiddenScopes.includes(scope) || processed.has(scope)) continue;

    if (scope.endsWith(".Write")) {
      const readScope = scope.replace(".Write", ".Read");
      processed.add(scope);
      processed.add(readScope);
      result.push({ scope: readScope, accessLevel: "readwrite" });
    } else if (scope.endsWith(".Read")) {
      const writeScope = scope.replace(".Read", ".Write");
      if (!scopes.includes(writeScope)) {
        processed.add(scope);
        result.push({ scope, accessLevel: "readonly" });
      }
      // If Write scope exists, it will be processed when we encounter it
    } else {
      processed.add(scope);
      result.push({ scope, accessLevel: null });
    }
  }

  return result;
};

interface ScopeListProps {
  requestedScopes: string[];
}

const ScopeList = ({ requestedScopes }: ScopeListProps) => {
  const { t } = useTranslation();
  const theme = useTheme();

  const mergedScopes = getMergedScopes(requestedScopes);

  return (
    <List dense sx={{ py: 0 }}>
      {mergedScopes.map(({ scope, accessLevel }) => {
        const scopeInfo = scopeDefinitions[scope];
        const Icon = scopeInfo?.icon || Description;

        return (
          <ListItem key={scope} disablePadding sx={{ py: 0.5 }}>
            <ListItemIcon sx={{ minWidth: 36 }}>
              <Icon fontSize="small" color="action" />
            </ListItemIcon>
            <ListItemText
              primary={
                <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                  <span>{scopeInfo ? t(scopeInfo.name, { defaultValue: scope }) : scope}</span>
                  {accessLevel && (
                    <Chip
                      label={t(accessLevel === "readonly" ? "oauth.scope.readonly" : "oauth.scope.readwrite")}
                      size="small"
                      sx={{
                        height: 18,
                        fontSize: "0.7rem",
                        backgroundColor:
                          accessLevel === "readonly"
                            ? alpha(theme.palette.info.main, 0.1)
                            : alpha(theme.palette.warning.main, 0.1),
                        color: accessLevel === "readonly" ? theme.palette.info.main : theme.palette.warning.main,
                      }}
                    />
                  )}
                </Box>
              }
              slotProps={{
                primary: { variant: "body2" },
              }}
            />
          </ListItem>
        );
      })}
    </List>
  );
};

export interface PhaseConsentProps {
  app: AppRegistration;
  requestedScopes: string[];
  selectedScopes: string[];
  onScopeToggle: (scope: string) => void;
  control: Control;
}

const PhaseConsent = ({ app, requestedScopes, control }: PhaseConsentProps) => {
  const { t } = useTranslation();
  const currentUser = SessionManager.currentUser();

  // Filter out hidden scopes for display
  const displayScopes = requestedScopes.filter((s) => !hiddenScopes.includes(s));

  return (
    <Box>
      <Stack direction="row" flexWrap="wrap" gap={1} mb={2} alignItems="baseline" sx={{ overflowWrap: "anywhere" }}>
        <Typography variant="body2" fontWeight={600}>
          {t(app.name)}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {currentUser?.email || currentUser?.nickname}
        </Typography>
      </Stack>
      <ScopeList requestedScopes={displayScopes} />
      {control.submit}
      {control.back}
    </Box>
  );
};

export default PhaseConsent;
