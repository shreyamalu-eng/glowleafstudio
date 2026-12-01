import { Card, CardHeader, PageHeader } from "@/components/ui";
import { UploadForm } from "./upload-form";

export default function NewCampaignPage() {
  return (
    <>
      <PageHeader eyebrow="New campaign" title="Upload the creator workbook" description="Creator roster + invitations, or a Guests + Event RSVP workbook." back={{ href: "/campaigns", label: "Campaigns" }} />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <UploadForm />
        <Card>
          <CardHeader title="Workbook format" />
          <div className="space-y-3 px-4 py-3 text-xs text-ink-soft">
            <div><div className="font-medium text-ink">Sheet “Creators”</div><code className="text-2xs">creator_id, name, email, niche, standard_fee, max_fee</code></div>
            <div><div className="font-medium text-ink">Sheet “Invitations”</div><code className="text-2xs">invite_id, creator_id, campaign, deliverables, post_deadline, manager_email</code> <span className="text-ink-faint">(optional: product)</span></div>
            <div className="rounded-2xl bg-muted px-3 py-2.5"><div className="font-medium text-ink">Or an event RSVP workbook</div><div>Sheet “Guests”: <code className="text-2xs">guest_id, name, email, vip</code></div><div>Sheet “Event”: <code className="text-2xs">event_id, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes</code></div></div>
            <p>Every invitation is emailed to the exact address in the workbook. Missing sheets, unknown creators, missing emails or invalid values block the whole campaign.</p>
          </div>
        </Card>
      </div>
    </>
  );
}
