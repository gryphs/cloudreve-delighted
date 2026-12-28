import { Alert, Box, DialogContent, useMediaQuery, useTheme } from "@mui/material";
import { useSnackbar } from "notistack";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Condition,
  ConditionType,
  searchConditions,
  SearchDraft,
  searchParams,
  validRanges,
} from "../../../../util/search";
import DraggableDialog from "../../../Dialogs/DraggableDialog";
import AddCondition from "./AddCondition";
import ConditionBox from "./ConditionBox";

interface AdvanceSearchProps {
  initial: SearchDraft;
  allowedBase: (base: string) => boolean;
  onBack: (draft: SearchDraft) => void;
  onSearch: (draft: SearchDraft) => void;
}

export default function AdvanceSearch({ initial, onBack, onSearch, allowedBase }: AdvanceSearchProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const mobile = useMediaQuery(theme.breakpoints.down("sm"));
  const { enqueueSnackbar } = useSnackbar();
  const [conditions, setConditions] = useState<Condition[]>(() => {
    const list = searchConditions(initial.params);
    if (!list.length) list.push({ type: ConditionType.name, case_folding: true });
    return [{ type: ConditionType.base, base_uri: initial.base }, ...list];
  });

  const add = (condition: Condition) => {
    if (conditions.some((item) => item.type === condition.type && item.id === condition.id)) {
      enqueueSnackbar(t("navbar.conditionDuplicate"), { variant: "warning" });
      return;
    }
    setConditions([...conditions, condition]);
  };
  const draft = { base: conditions[0].base_uri!, params: searchParams(conditions) };
  const valid = validRanges(draft.params);
  const allowed = allowedBase(draft.base);
  const canSubmit = valid && allowed && searchConditions(draft.params).length > 0;
  return (
    <DraggableDialog
      title={t("navbar.advancedSearch")}
      showActions
      showCancel
      disabled={!canSubmit}
      okText={t("searchFilters.search")}
      cancelText={t("searchFilters.back")}
      onAccept={() => onSearch(draft)}
      secondaryAction={<AddCondition onConditionAdd={add} />}
      dialogProps={{
        className: "delighted-interactions",
        open: true,
        onClose: () => onBack(draft),
        fullWidth: true,
        fullScreen: mobile,
        maxWidth: "sm",
        "aria-label": t("navbar.advancedSearch"),
        sx: {
          "& .MuiDialogActions-root": { flexWrap: "wrap", rowGap: 1, px: { xs: 1.5, sm: 3 } },
          "& .MuiButton-root": { textTransform: "none" },
        },
      }}
    >
      <DialogContent>
        {!valid && <Alert severity="warning">{t("searchFilters.invalidRange")}</Alert>}
        {!allowed && <Alert severity="warning">{t("searchFilters.invalidScope")}</Alert>}
        {conditions.map((condition, index) => (
          <Box className="delighted-enter" key={`${condition.type} ${condition.id}`}>
            <ConditionBox
              index={index}
              condition={condition}
              onRemove={index === 0 ? undefined : () => setConditions(conditions.filter((item) => item !== condition))}
              onChange={(next) => setConditions(conditions.map((item) => (item === condition ? next : item)))}
            />
          </Box>
        ))}
      </DialogContent>
    </DraggableDialog>
  );
}
