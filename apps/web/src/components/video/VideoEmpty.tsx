import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/** What a panel says before it has anything to show. */
export function VideoEmpty(props: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly children: ReactNode;
}) {
  const Icon = props.icon;
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <Icon className="size-7 text-muted-foreground" strokeWidth={1.5} />
      <b className="font-semibold text-sm">{props.title}</b>
      <span className="max-w-72 text-balance text-sm text-muted-foreground">{props.children}</span>
    </div>
  );
}
