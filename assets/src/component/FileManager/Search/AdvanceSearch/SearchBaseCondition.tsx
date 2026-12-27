import { PathSelectorForm } from "../../../Common/Form/PathSelectorForm.tsx";
import { defaultPath } from "../../../../hooks/useNavigation.tsx";
import { Condition } from "./ConditionBox.tsx";
import { useTranslation } from "react-i18next";

export const SearchBaseCondition = ({
  condition,
  onChange,
}: {
  onChange: (condition: Condition) => void;
  condition: Condition;
}) => {
  const { t } = useTranslation();
  return (
    <PathSelectorForm
      onChange={(path) => onChange({ ...condition, base_uri: path })}
      path={condition.base_uri ?? defaultPath}
      variant={"searchIn"}
      textFieldProps={{
        inputProps: { "aria-label": t("searchFilters.location") },
        onKeyDown: (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.currentTarget.click();
          }
        },
        sx: {
          "& .MuiOutlinedInput-input": {
            paddingTop: "15.5px",
            paddingBottom: "15.5px",
          },
        },
      }}
    />
  );
};
