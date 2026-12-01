import { Card, CardHeader, PageHeader } from "@/components/ui";
import { UploadForm } from "./upload-form";

export default function NewCampaignPage() {
  return (
    <>
      <PageHeader eyebrow="New campaign" title="Upload the creator workbook" description="Upload the roster and invitation workbook." back={{ href: "/campaigns", label: "Campaigns" }} />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <UploadForm />
        <Card>
          <CardHeader title="Workbook format" />
          <div className="space-y-3 px-4 py-3 text-xs text-ink-soft">
            <div><div className="font-medium text-ink">Sheet “Creators”</div><code className="text-2xs">creator_id, name, email, niche, standard_fee, max_fee</code></div>
            <div><div className="font-medium text-ink">Sheet “Invitations”</div><code className="text-2xs">invite_id, creator_id, campaign, deliverables, post_deadline, manager_email</code> <span className="text-ink-faint">(optional: product)</span></div>
            <p>Every invitation is emailed to the exact address on the roster. Missing sheets, unknown creators, missing emails or invalid fees block the whole campaign.</p>
          </div>
        </Card>
      </div>
    </>
  );
}
