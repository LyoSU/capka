"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Bell, ChevronRight, Copy, FileText, Folder, Inbox, Loader2, MessageSquare, Pencil, Plus, Search, Settings, Trash2, Users } from "lucide-react";

import { useTheme } from "@/components/providers";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleGroup } from "@/components/ui/bubble";
import { Button, IconButton } from "@/components/ui/button";
import { Card, Glass } from "@/components/ui/card";
import { Choice } from "@/components/ui/choice";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandKbd, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, floating, menuRow } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Group, Section, SettingRow, Value } from "@/components/ui/group";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberField } from "@/components/ui/number-field";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MenuRow, Row, RowText } from "@/components/ui/row";
import { Segmented, ToggleGroup, ToggleGroupItem } from "@/components/ui/segmented";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SheetShell, ShellNav, ShellNavItem, WindowShell } from "@/components/ui/shell";
import { Skeleton } from "@/components/ui/skeleton";
import { EffectBadge, StateGlyph, StatusPill } from "@/components/ui/status-pill";
import { Switch } from "@/components/ui/switch";
import { Table, TableCell, TableHead } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { TimeField } from "@/components/ui/time-field";
import { Hint } from "@/components/ui/tooltip";

/** Simulated states, for a screenshot that cannot hover or tab. */
const HOVER = { solid: "bg-primary/88", fill: "bg-fill-strong", ghost: "bg-fill", glass: "", danger: "bg-state-err/88" } as const;
const FOCUS = "outline-2 outline-offset-2 outline-ring outline-solid";

function Block({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="px-1 text-caption font-medium text-faint">{title}</h2>
      <div className={className ?? "flex flex-wrap items-center gap-3"}>{children}</div>
    </section>
  );
}

const SWATCHES = ["background", "card", "popover", "foreground", "muted-foreground", "faint", "fill", "fill-strong", "border", "primary", "ring", "bubble", "state-work", "state-work-surface", "state-need", "state-need-surface", "state-done", "state-done-surface", "state-err"];
// Literal class names, so Tailwind's scanner sees every step.
const TYPE = [
  ["display", "text-display"],
  ["page", "text-page"],
  ["heading", "text-heading"],
  ["title", "text-title"],
  ["read", "text-read"],
  ["body", "text-body"],
  ["ui", "text-ui"],
  ["meta", "text-meta"],
  ["caption", "text-caption"],
] as const;

export function SystemHarness() {
  const params = useSearchParams();
  const open = params.get("open");
  const { setTheme } = useTheme();
  const themeParam = params.get("theme");
  React.useEffect(() => {
    if (themeParam === "light" || themeParam === "dark") setTheme(themeParam);
  }, [themeParam, setTheme]);

  const [sw, setSw] = React.useState(true);
  const [seg, setSeg] = React.useState<"day" | "week" | "month">("week");
  const [tab, setTab] = React.useState<"chat" | "branches">("chat");
  const [choice, setChoice] = React.useState<"a" | "b" | "c">("a");
  const [time, setTime] = React.useState("09:00");
  const [dialog, setDialog] = React.useState(open === "dialog");
  const [alert, setAlert] = React.useState(open === "alert");
  const [sheet, setSheet] = React.useState(open === "sheet");
  const [command, setCommand] = React.useState(open === "command");
  const [settings, setSettings] = React.useState(open === "settings");
  const [section, setSection] = React.useState("notifications");
  const sampleError = React.useMemo(() => Object.assign(new Error("ECONNRESET upstream"), { digest: "abc123" }), []);

  const nav = (
    <ShellNav label="Sections">
      {["general", "notifications", "memory", "connections", "automations"].map((k) => (
        <ShellNavItem key={k} active={section === k} onClick={() => setSection(k)}>
          {k[0].toUpperCase() + k.slice(1)}
        </ShellNavItem>
      ))}
    </ShellNav>
  );
  const settingsBody = (
    <>
      <Group>
        <SettingRow title="When a decision is needed" control={<Switch defaultChecked aria-label="When a decision is needed" />} />
        <SettingRow title="When a branch finishes" hint="Only for branches you started" control={<Switch defaultChecked aria-label="When a branch finishes" />} />
        <SettingRow title="Copy to Telegram" control={<Switch aria-label="Copy to Telegram" />} />
      </Group>
      <Section title="Quiet hours" description="No notifications in this window">
        <Group>
          <SettingRow title="Quiet hours" control={<Value>20:00 – 08:00</Value>} />
        </Group>
      </Section>
    </>
  );

  if (open === "window") {
    return (
      <WindowShell
        backHref="/dev/system"
        backLabel="Back to chat"
        name="Capka administration"
        badge={<Badge variant="solid" className="h-dense px-3.5 text-meta">Administrator</Badge>}
        nav={
          <ShellNav label="Admin sections" footer="Version 0.48 · up to date">
            {["Overview", "Models and keys", "People", "Rules", "Connections", "Spending", "Log"].map((k, i) => (
              <ShellNavItem key={k} active={i === 0}>{k}</ShellNavItem>
            ))}
          </ShellNav>
        }
        title="Overview"
        note="Everything is running normally"
      >
        {settingsBody}
      </WindowShell>
    );
  }

  return (
    <div data-harness className="h-dvh overflow-y-auto bg-background text-foreground">
      <div className="mx-auto flex max-w-5xl flex-col gap-10 px-4 py-8 md:px-8">
        <header className="flex flex-wrap items-center gap-4">
          <h1 className="flex-1 text-page font-semibold">System</h1>
          <Segmented
            label="Theme"
            as="radiogroup"
            value={themeParam === "dark" ? "dark" : "light"}
            onChange={(k) => setTheme(k)}
            options={[{ key: "light", label: "Light" }, { key: "dark", label: "Dark" }]}
          />
        </header>

        <Block title="Colour" className="grid grid-cols-3 gap-2 sm:grid-cols-5 md:grid-cols-7">
          {SWATCHES.map((c) => (
            <div key={c} className="flex flex-col gap-1">
              <div className="h-12 rounded-row shadow-paper" style={{ background: `var(--${c})` }} />
              <span className="truncate text-caption text-muted-foreground">{c}</span>
            </div>
          ))}
        </Block>

        <Block title="Type" className="flex flex-col gap-1">
          {TYPE.map(([t, cls]) => (
            <p key={t} className={`${cls} truncate`}>
              <span className="font-semibold">{t}</span> <span className="text-muted-foreground">The agent finished the quarterly report</span>
            </p>
          ))}
          <p className="font-mono text-meta">font-mono: const total = rows.reduce((a, r) =&gt; a + r.sum, 0)</p>
        </Block>

        <Block title="Button — variant × state (44 default)" className="grid grid-cols-[auto_repeat(5,minmax(8rem,1fr))] items-center gap-3 overflow-x-auto pb-2">
          <span />
          {["rest", "hover", "focus", "disabled", "loading"].map((s) => (
            <span key={s} className="text-caption text-faint">{s}</span>
          ))}
          {(["solid", "fill", "ghost", "glass", "danger"] as const).map((v) => (
            <React.Fragment key={v}>
              <span className="text-meta text-muted-foreground">{v}</span>
              <Button variant={v}>Continue</Button>
              <Button variant={v} className={HOVER[v]}>Continue</Button>
              <Button variant={v} className={FOCUS}>Continue</Button>
              <Button variant={v} disabled>Continue</Button>
              <Button variant={v} disabled>
                <Loader2 className="animate-spin" />
                Saving
              </Button>
            </React.Fragment>
          ))}
        </Block>

        <Block title="Button — sizes, IconButton">
          <Button>Default 44</Button>
          <Button size="dense" variant="fill">Dense 36</Button>
          <Button variant="fill">
            <Plus />
            With icon
          </Button>
          <IconButton label="Search" variant="fill">
            <Search />
          </IconButton>
          <IconButton label="Settings" variant="glass">
            <Settings />
          </IconButton>
          <IconButton label="Copy" size="icon-dense">
            <Copy />
          </IconButton>
          <IconButton label="Delete" variant="danger" size="icon-dense">
            <Trash2 />
          </IconButton>
        </Block>

        <Block title="Fields" className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="f1">Name</Label>
            <Input id="f1" placeholder="Quarterly report" />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="f2">Invalid</Label>
            <Input id="f2" defaultValue="not-an-email" aria-invalid />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="f3">Focus (simulated)</Label>
            <Input id="f3" defaultValue="Focused" className="ring-2 ring-ring" />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="f4">Disabled · dense</Label>
            <Input id="f4" size="dense" defaultValue="Read only" disabled />
          </div>
          <div className="flex flex-col gap-2 md:col-span-2">
            <Label htmlFor="f5">Textarea (grows, no grip)</Label>
            <Textarea id="f5" defaultValue={"Summarise the attached contract.\nKeep it to one page."} />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Select defaultValue="uk" items={{ uk: "Ukrainian", en: "English" }}>
              <SelectTrigger aria-label="Language">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="uk">Ukrainian</SelectItem>
                <SelectItem value="en">English</SelectItem>
              </SelectContent>
            </Select>
            <Select defaultValue="m" items={{ m: "This month", y: "This year" }}>
              <SelectTrigger size="dense" aria-label="Period">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="m">This month</SelectItem>
                <SelectItem value="y">This year</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <NumberField defaultValue={5} min={0} max={99} aria-label="Count" />
            <TimeField value={time} onChange={setTime} aria-label="Start" />
          </div>
          <div className="flex items-center gap-4">
            <Switch checked={sw} onCheckedChange={setSw} aria-label="On" />
            <Switch aria-label="Off" />
            <Switch defaultChecked disabled aria-label="Disabled" />
          </div>
          <Choice
            label="Thread"
            value={choice}
            onChange={setChoice}
            options={[
              { key: "a", label: "Reply in the same conversation", dot: "var(--state-work)" },
              { key: "b", label: "Start a new branch", hint: "Runs alone and reports back" },
              { key: "c", label: "Ask me each time" },
            ]}
          />
        </Block>

        <Block title="Segmented · Tabs · ToggleGroup">
          <Segmented label="Period" value={seg} onChange={setSeg} options={[{ key: "day", label: "Day" }, { key: "week", label: "Week" }, { key: "month", label: "Month" }]} />
          <Segmented label="Effect" as="radiogroup" size="dense" value="ask" onChange={() => {}} options={[{ key: "allow", label: "Allow" }, { key: "ask", label: "Ask", tone: "text-state-need" }, { key: "deny", label: "Deny" }]} readout="Custom" />
          <Segmented variant="glass" label="View" value={tab} onChange={setTab} options={[{ key: "chat", label: "Conversation" }, { key: "branches", label: "Branches" }]} className="w-80" />
          <ToggleGroup multiple defaultValue={["1", "3"]} aria-label="Weekdays">
            {["1", "2", "3", "4", "5"].map((d) => (
              <ToggleGroupItem key={d} value={d}>{["Mo", "Tu", "We", "Th", "Fr"][Number(d) - 1]}</ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Block>

        <Block title="Floating surfaces (static previews) and triggers" className="grid items-start gap-4 md:grid-cols-3">
          <div className={floating + " relative"}>
            <div className={menuRow + " bg-fill"}><Pencil className="text-muted-foreground" />Rename</div>
            <div className={menuRow}><Folder className="text-muted-foreground" />Move to project</div>
            <div className="mx-3 my-1.5 h-px bg-border" />
            <div className={menuRow + " text-state-err"}><Trash2 />Delete</div>
          </div>
          <div className={floating + " relative p-4"}>
            <p className="text-ui font-semibold">Context</p>
            <p className="text-meta text-muted-foreground">42% of the window is in use.</p>
          </div>
          <div className="flex flex-col items-start gap-3">
            <span className="inline-flex items-center gap-2 rounded-chip bg-foreground px-2.5 py-1.5 text-caption font-medium text-background">
              New branch <span className="opacity-70">⌘B</span>
            </span>
            <CommandKbd>⌘K</CommandKbd>
            <div className="flex flex-wrap gap-2">
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="fill" size="dense" />}>Menu</DropdownMenuTrigger>
                <DropdownMenuContent>
                  <DropdownMenuItem><Pencil />Rename</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive"><Trash2 />Delete</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Popover>
                <PopoverTrigger render={<Button variant="fill" size="dense" />}>Popover</PopoverTrigger>
                <PopoverContent>Popover body</PopoverContent>
              </Popover>
              <Hint label="Tooltip">
                <Button variant="fill" size="dense">Hover</Button>
              </Hint>
              <Button variant="fill" size="dense" onClick={() => toast.success("Saved", { description: "Your changes are live." })}>Toast</Button>
            </div>
          </div>
        </Block>

        <Block title="Overlays">
          <Button variant="fill" onClick={() => setDialog(true)}>Dialog</Button>
          <Button variant="fill" onClick={() => setAlert(true)}>Alert</Button>
          <Button variant="fill" onClick={() => setSheet(true)}>Sheet</Button>
          <Button variant="fill" onClick={() => setCommand(true)}>Command</Button>
          <Button variant="fill" onClick={() => setSettings(true)}>Settings sheet</Button>
          <Button variant="fill" render={<a href="/dev/system?open=window" />} nativeButton={false}>Admin window</Button>
        </Block>

        <Block title="Material: glass for navigation, paper for content" className="grid gap-4 md:grid-cols-[17rem_1fr]">
          <Glass shape="panel">
            <Row active><MessageSquare />Conversation</Row>
            <Row><Folder />Projects</Row>
            <Row><Users />People</Row>
            <Row disabled><Bell />Disabled row</Row>
            <Row size="tall"><FileText /><RowText title="Contract review" sub="Waiting for you · 2 min" /></Row>
          </Glass>
          <div className="flex flex-col gap-4">
            <Glass>
              <IconButton label="Back" size="icon"><ChevronRight className="rotate-180" /></IconButton>
              <span className="flex-1 truncate text-ui font-medium">Glass bar · 52</span>
              <StatusPill state="need">Waiting for you</StatusPill>
            </Glass>
            <Card className="p-5">
              <p className="text-body font-semibold">Paper card</p>
              <p className="text-meta text-muted-foreground">What a person reads sits on paper.</p>
            </Card>
            <Card variant="fill" className="p-5">
              <p className="text-body font-semibold">Fill well</p>
            </Card>
            <Card className="p-1.5">
              <ul>
                <MenuRow href="/dev/system" title="Weekly sales" meta="12 files · yesterday" leading={<Folder />} menuLabel="Actions" items={[{ key: "r", label: "Rename", icon: <Pencil />, onSelect: () => {} }]} />
              </ul>
            </Card>
          </div>
        </Block>

        <Block title="Settings: Section · Group · SettingRow · Value" className="flex flex-col gap-6">
          {settingsBody}
        </Block>

        <Block title="State">
          {(["work", "need", "done", "err", "wait", "watch", "neutral"] as const).map((s) => (
            <StatusPill key={s} state={s}>{s}</StatusPill>
          ))}
          <span className="flex items-center gap-3 text-muted-foreground">
            {(["work", "need", "done", "err", "wait", "watch"] as const).map((s) => <StateGlyph key={s} state={s} />)}
          </span>
          <Badge>Default</Badge>
          <Badge variant="solid">Admin</Badge>
          <Badge variant="need">Needs key</Badge>
          <Badge variant="err">Failed</Badge>
          <EffectBadge effect="allow" label="Allowed" />
          <EffectBadge effect="ask" label="Ask first" />
          <EffectBadge effect="deny" label="Denied" />
        </Block>

        <Block title="Bubbles" className="flex flex-col gap-2">
          <Bubble from="me">Can you compare these two offers and tell me which is cheaper over three years?</Bubble>
          <BubbleGroup>
            <Bubble from="agent">The second offer is cheaper by 14%.</Bubble>
            <Bubble from="agent">The first one has a cancellation fee you would pay in year two.</Bubble>
          </BubbleGroup>
        </Block>

        <Block title="Empty · Error · Skeleton" className="grid gap-4 md:grid-cols-3">
          <EmptyState card icon={Inbox} title="No automations yet" hint="Create one to run a task on a schedule." action={<Button size="dense">New automation</Button>} />
          <div className="[&>div]:min-h-0 [&>div]:p-0">
            <ErrorState error={sampleError} retry={() => {}} />
          </div>
          <div className="flex flex-col gap-3 rounded-card bg-card p-4 shadow-paper">
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-control w-full" />
          </div>
        </Block>

        <Block title="Table" className="block">
          <Card className="overflow-hidden">
            <Table>
              <thead>
                <tr>
                  <TableHead>Region</TableHead>
                  <TableHead num>Q1</TableHead>
                  <TableHead num>Q2</TableHead>
                  <TableHead num>Change</TableHead>
                </tr>
              </thead>
              <tbody>
                {[["Kyiv", "1 240", "1 380", "+11.3%"], ["Lviv", "860", "910", "+5.8%"], ["Odesa", "720", "690", "−4.2%"]].map((r) => (
                  <tr key={r[0]}>
                    {r.map((c, i) => <TableCell key={i} num={i > 0}>{c}</TableCell>)}
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </Block>

        <Block title="Label · Separator · Collapsible" className="flex flex-col gap-3">
          <Separator />
          <Collapsible>
            <CollapsibleTrigger className="flex min-h-control items-center gap-1.5 text-meta text-muted-foreground [&[data-panel-open]>svg]:rotate-90">
              <ChevronRight className="size-4 transition-transform" />
              Details
            </CollapsibleTrigger>
            <CollapsibleContent className="pb-2 text-meta">Hidden until opened.</CollapsibleContent>
          </Collapsible>
        </Block>
      </div>

      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>Conversations in a project share files.</DialogDescription>
          </DialogHeader>
          <Input placeholder="Name" aria-label="Name" />
          <DialogFooter>
            <Button variant="fill" onClick={() => setDialog(false)}>Cancel</Button>
            <Button>Create</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={alert} onOpenChange={setAlert}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this conversation?</AlertDialogTitle>
            <AlertDialogDescription>Its files stay in the project.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="danger">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <Sheet open={sheet} onOpenChange={setSheet}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>Weekly sales</SheetTitle>
          </SheetHeader>
          <div className="flex flex-col px-2 pb-2">
            <Row size="tall"><Pencil />Rename</Row>
            <Row size="tall"><Folder />Move to project</Row>
            <Row size="tall" className="text-state-err"><Trash2 />Delete</Row>
          </div>
        </SheetContent>
      </Sheet>
      <CommandDialog open={command} onOpenChange={setCommand} title="Command" description="Search">
        <CommandInput placeholder="Search or jump to…" />
        <CommandList>
          <CommandEmpty>Nothing found</CommandEmpty>
          <CommandGroup heading="Go to">
            <CommandItem><MessageSquare />Conversation</CommandItem>
            <CommandItem><Folder />Projects</CommandItem>
            <CommandItem><Settings />Settings</CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>
      <SheetShell open={settings} onOpenChange={setSettings} title={section[0].toUpperCase() + section.slice(1)} nav={nav}>
        {settingsBody}
      </SheetShell>
    </div>
  );
}
