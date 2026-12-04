import { Button } from "antd";
import { IconChevronLeft } from "@tabler/icons-react";
import { AppIcon } from "./AppIcon";
import { borderB } from "./styles";

/** The way back from a full-screen detail to its list, on a phone. Stays in view while the detail scrolls. */
export function BackBar({ label, onClick }: Readonly<{ label: string; onClick: () => void }>) {
  return (
    <div className={`kxd:sticky kxd:top-0 kxd:z-10 kxd:bg-surface kxd:px-2 kxd:py-1 ${borderB}`}>
      <Button
        type="text"
        onClick={onClick}
        aria-label={label}
        icon={<AppIcon icon={IconChevronLeft} size="sm" />}
      >
        {label}
      </Button>
    </div>
  );
}
