/**
 * An icon the content names, drawn. `Content.ts` is data and holds only
 * the name; the drawings are the component library's, and this is the one
 * place that joins the two. The compiler checks that every name has one.
 */
import type { Html } from "@effect/ui/html";
import * as Icons from "#ui/icons";
import type { IconName } from "../Content.ts";

const drawings = {
  AppWindow: Icons.AppWindow,
  ArrowDownLeft: Icons.ArrowDownLeft,
  ArrowLeftRight: Icons.ArrowLeftRight,
  ArrowUpRight: Icons.ArrowUpRight,
  BellRing: Icons.BellRing,
  Braces: Icons.Braces,
  Building: Icons.Building,
  ChartGantt: Icons.ChartGantt,
  FileCode: Icons.FileCode,
  Filter: Icons.Filter,
  Gauge: Icons.Gauge,
  Globe: Icons.Globe,
  History: Icons.History,
  Mail: Icons.Mail,
  Refresh: Icons.Refresh,
  Replay: Icons.Replay,
  ScanSearch: Icons.ScanSearch,
  ShieldCheck: Icons.ShieldCheck,
  Signature: Icons.Signature,
  Split: Icons.Split,
  Tags: Icons.Tags,
  Terminal: Icons.Terminal,
  Users: Icons.Users,
  Webhook: Icons.Webhook,
} satisfies Record<IconName, unknown>;

/** The icon called `name`, `size` pixels square, in the colour of the text around it. */
export const Icon = <M>(h: Html.H<M>, name: IconName, size: number) =>
  drawings[name](h, size);
