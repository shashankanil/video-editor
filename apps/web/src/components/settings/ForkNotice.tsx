import { product } from "@editor/product";
import { T, useGT } from "gt-react";

import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

/** Says in About what this app was made from, and that its makers have nothing to do with it. */
export function ForkNotice() {
  const gt = useGT();
  if (product.forkOf === null) return null;
  const { name: original, company, url } = product.forkOf;
  return (
    <SettingsRow
      title={gt`Unofficial fork`}
      description={gt`${{ app: product.name }} is an unofficial fork of ${{ original }}. It is not affiliated with ${{ company }}.`}
      control={
        <Button
          render={<a href={url} target="_blank" rel="noreferrer noopener" />}
          size="sm"
          variant="outline"
        >
          <T>View original</T>
        </Button>
      }
    />
  );
}
