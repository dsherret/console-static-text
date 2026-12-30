import { step } from "gagen";

export const checkout = step({
  uses: "actions/checkout@v7",
});

export const installDeno = step.dependsOn(checkout)({
  name: "Install deno",
  uses: "denoland/setup-deno@v2",
  with: {
    cache: true,
    "deno-version": "2.x",
  },
});

export function setupNode(options?: { registryUrl?: string }) {
  return step.comesAfter(checkout, installDeno)({
    uses: "actions/setup-node@v7",
    with: {
      "node-version": "24.x",
      ...(options?.registryUrl ? { "registry-url": options.registryUrl } : {}),
    },
  });
}
