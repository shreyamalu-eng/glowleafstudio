import { Card, CardHeader, Notice, Stat, Table, Td, Th } from "./ui";
import { inr } from "@/lib/utils";

/* eslint-disable @typescript-eslint/no-explicit-any */
export function ValidationReport({ validation, doNotContact = [] }: { validation: any; doNotContact?: string[] }) {
  if (!validation) return null;
  const { ok, errors = [], warnings = [], preview } = validation;
  return (
    <div className="space-y-4">
      {!ok && (
        <Card className="border-red-200">
          <CardHeader title={`${errors.length} problem${errors.length === 1 ? "" : "s"} found — campaign blocked`} description="No emails were sent. Fix these rows in the workbook and upload it again." />
          <Table>
            <thead><tr><Th className="w-32">Sheet</Th><Th className="w-16">Row</Th><Th className="w-36">Field</Th><Th>Problem</Th></tr></thead>
            <tbody>{errors.map((e: any, i: number) => (
              <tr key={i}><Td className="text-xs">{e.sheet}</Td><Td className="font-mono text-xs">{e.row ?? "—"}</Td><Td className="font-mono text-xs">{e.field ?? "—"}</Td><Td className="text-red-800">{e.message}</Td></tr>
            ))}</tbody>
          </Table>
        </Card>
      )}
      {warnings.length > 0 && (
        <Notice tone="warn" title={`${warnings.length} warning${warnings.length === 1 ? "" : "s"} (not blocking)`}>
          <ul className="list-disc pl-4">{warnings.map((w: any, i: number) => <li key={i}>{w.message}</li>)}</ul>
        </Notice>
      )}
      {doNotContact.length > 0 && (
        <Notice tone="warn" title="Do-not-contact addresses in this workbook">
          These creators previously opted out and will not be emailed; their invitations will be recorded as DECLINED: {doNotContact.join(", ")}
        </Notice>
      )}
      {ok && preview && preview.event && (
        <>
          <Card className="grid grid-cols-2 divide-x divide-line sm:grid-cols-5">
            <Stat label="Event" value={<span className="text-lg">{preview.event.name}</span>} hint={preview.event.eventId} />
            <Stat label="Guests" value={preview.invitationCount} hint={`${preview.recipients.filter((r: any) => r.vip).length} VIP`} />
            <Stat label="Seats" value={preview.event.capacity} />
            <Stat label="Reminder after" value={`${preview.event.reminderGapMinutes}m`} hint={`RSVP window ${preview.event.rsvpWindowMinutes}m`} />
            <Stat label="Host" value={<span className="text-sm">{preview.event.hostEmail}</span>} hint="gets escalations + summary" />
          </Card>
          <Card>
            <CardHeader title="Guests" description="Each guest gets their own invitation at the exact address below. VIPs are invited first; once the venue is full, further yeses go to the host." />
            <Table>
              <thead><tr><Th>Invite</Th><Th>Guest</Th><Th>Email (recipient)</Th><Th>VIP</Th></tr></thead>
              <tbody>{preview.recipients.map((r: any) => (
                <tr key={r.inviteCode}>
                  <Td><span className="rounded-full bg-muted px-2.5 py-1 font-mono text-2xs font-semibold">{r.inviteCode}</span></Td>
                  <Td className="font-semibold">{r.name}</Td>
                  <Td className="font-mono text-xs">{r.email}{doNotContact.includes(r.email.toLowerCase()) && <span className="ml-2 text-2xs text-glow-700">do not contact</span>}</Td>
                  <Td>{r.vip ? <span className="rounded-full bg-butter px-2.5 py-1 text-2xs font-bold text-[#8A5A00]">VIP</span> : <span className="text-ink-faint">—</span>}</Td>
                </tr>
              ))}</tbody>
            </Table>
          </Card>
        </>
      )}
      {ok && preview && !preview.event && (
        <>
          <Card className="grid grid-cols-2 divide-x divide-line sm:grid-cols-5">
            <Stat label="Creators" value={preview.creatorCount} />
            <Stat label="Invitations" value={preview.invitationCount} />
            <Stat label="Standard budget" value={inr(preview.standardBudget)} />
            <Stat label="Max approved" value={inr(preview.maxBudget)} />
            <Stat label="Managers" value={preview.managers.length} hint={preview.managers.join(", ")} />
          </Card>
          <Card>
            <CardHeader title="Recipients" description={`Campaign: ${preview.campaigns.join(", ")}. Emails go to these exact addresses from the workbook.`} />
            <Table>
              <thead><tr><Th>Invite</Th><Th>Creator</Th><Th>Email (recipient)</Th><Th className="text-right">Opening offer</Th><Th className="text-right">Max approved</Th></tr></thead>
              <tbody>{preview.recipients.map((r: any) => (
                <tr key={r.inviteCode}>
                  <Td className="font-mono text-xs font-medium">{r.inviteCode}</Td>
                  <Td>{r.name} <span className="text-2xs text-ink-faint">{r.creatorRef}</span></Td>
                  <Td className="font-mono text-xs">{r.email}{doNotContact.includes(r.email.toLowerCase()) && <span className="ml-2 text-2xs text-red-700">do not contact</span>}</Td>
                  <Td className="text-right tabular">{inr(r.standardFee)}</Td>
                  <Td className="text-right tabular text-ink-soft">{inr(r.maxFee)}</Td>
                </tr>
              ))}</tbody>
            </Table>
          </Card>
        </>
      )}
    </div>
  );
}
