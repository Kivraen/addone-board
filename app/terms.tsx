import { theme } from "@/constants/theme";
import { HeaderBackButton } from "@/components/app/header-back-button";
import { View } from "react-native";

import { LegalBodyCopy, LegalCard, LegalPage, LegalSectionTitle } from "@/components/app/legal-page";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";
import { ADDONE_LEGAL_LAST_UPDATED_LABEL } from "@/constants/legal";

export default function TermsRoute() {
  return (
    <ScreenScrollView contentContainerStyle={{ paddingTop: process.env.EXPO_OS === "web" ? theme.layout.scrollTop : 5 }} contentMaxWidth={560} safeAreaEdges={["top", "left", "right", "bottom"]}>
      <ScreenSection style={{ gap: 18 }}>
        <HeaderBackButton fallbackHref="/profile" />
        <LegalPage
          intro="These terms govern your use of the AddOne app, the AddOne board, the website, and related services."
          title="Terms of Use"
        >
          <LegalCard>
            <LegalSectionTitle>Last updated</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>{ADDONE_LEGAL_LAST_UPDATED_LABEL}</LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Operator, eligibility, and account use</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                AddOne is operated from Los Angeles, California. Unless a separate checkout, platform, or hardware flow says
                otherwise, contact support@justadd.one for questions, complaints, or claims about the app and related
                services.
              </LegalBodyCopy>
              <LegalBodyCopy>
                AddOne is intended for adults 18 and older. By using AddOne, you represent that you are at least 18, can form
                a binding agreement, and will use the product only for lawful personal or internal purposes.
              </LegalBodyCopy>
              <LegalBodyCopy>
                You are responsible for the email address, sign-in flow, devices, network environment, and connected hardware
                tied to your AddOne account, and for all activity that happens through that account. Keep your device access,
                email access, and account details accurate and secure. If you believe someone accessed your account without
                permission, contact AddOne support promptly.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Hardware dependency, user responsibilities, and separate sale terms</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                AddOne is a companion product for the AddOne board. Many core features depend on compatible hardware, an
                authenticated account, internet access, local-network setup conditions, third-party infrastructure, electrical
                power, and current software support.
              </LegalBodyCopy>
              <LegalBodyCopy>
                You are responsible for using supported devices, keeping your environment reasonably secure, following setup
                instructions, maintaining access to the email address tied to the account, and not relying on AddOne for any
                critical, hazardous, or high-risk use.
              </LegalBodyCopy>
              <LegalBodyCopy>
                If AddOne offers hardware sales, preorder terms, shipping terms, return terms, or limited hardware warranty
                terms, those commerce-specific terms may be provided separately at checkout or on the website and will control
                over any conflict with these general app terms.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Email communication and preferences</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                By creating or using an AddOne account, you agree that AddOne may send account, service, onboarding, habit,
                board progress, and product emails related to the app and AddOne board. Sign-in codes and account security
                emails are service messages and are separate from optional lifecycle or marketing-style email.
              </LegalBodyCopy>
              <LegalBodyCopy>
                Non-service onboarding, habit tips, board progress, product update, survey invitation, founder note, and related
                lifecycle emails are enabled by default. You can unsubscribe or manage categories from Profile {` > `}Email
                preferences, or by using the unsubscribe or manage-preferences links included in Brevo-powered emails. Those
                preference links may remain valid long-term because they only manage optional AddOne email settings.
              </LegalBodyCopy>
              <LegalBodyCopy>
                Brevo may record transactional email delivery, opens, and link clicks linked to the recipient address, account,
                or email. AddOne does not currently subscribe to or store Brevo open/click webhook events in Supabase; AddOne
                stores delivery and suppression events used for deliverability, unsubscribe, bounce, complaint, and operational
                handling.
              </LegalBodyCopy>
              <LegalBodyCopy>
                Replies to founder-led AddOne emails may be read and handled as support, product feedback, or account-related
                correspondence. Do not include sensitive information that is not needed for the conversation.
              </LegalBodyCopy>
              <LegalBodyCopy>
                Some AddOne emails may invite you to answer short optional feedback surveys. Survey responses may be handled as
                product feedback and stored by AddOne and its form provider so the team can review and improve the app,
                hardware, onboarding, and habit experience. Feedback links use a random token, survey stage, and source, and
                expire after about 180 days.
              </LegalBodyCopy>
              <LegalBodyCopy>
                AddOne may add or change email categories, feedback prompts, board-progress summaries, product updates, or
                personalization as the product evolves. Optional emails remain subject to your preferences, and service or legal
                notices may still be sent when needed to operate or protect the account.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>License, profile content, and acceptable use</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                AddOne grants you a limited, revocable, non-exclusive, non-transferable right to use the app and related
                services for their intended personal or internal use. AddOne and its licensors keep all rights, title, and
                interest in the app, firmware, service, branding, and related materials.
              </LegalBodyCopy>
              <LegalBodyCopy>
                You keep ownership of the profile details, avatar images, feedback, and other content you submit, but you grant
                AddOne a non-exclusive, worldwide, royalty-free license to host, store, reproduce, adapt, display, and share
                that content as needed to operate the app, friends features, support flows, and related services.
              </LegalBodyCopy>
              <LegalBodyCopy>
                Do not use AddOne to break the law, harm other people, bypass security, interfere with device operation,
                copy or reverse engineer protected parts of the service except where law clearly allows it, or access another
                user&apos;s account, board, or data without authorization.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Zero tolerance for objectionable content and abuse</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                AddOne has zero tolerance for objectionable content and abusive behavior in any part of the app that reaches
                other users, including profile display name, username, avatar image, and habit name shown to
                other people. Prohibited content includes, without limitation: sexual or pornographic material; harassment,
                bullying, stalking, or targeted abuse; hate speech or content that attacks a person or group on the basis of
                race, ethnicity, national origin, religion, disability, sex, gender identity, sexual orientation, age, or
                serious disease; threats of violence or self-harm; promotion of illegal activity; impersonation; spam; and
                any content that violates another person&apos;s rights.
              </LegalBodyCopy>
              <LegalBodyCopy>
                Users may report objectionable content or abusive behavior from inside the app (tap Report on a
                person&apos;s page or in your list of people, or email {ADDONE_SUPPORT_EMAIL}). AddOne reviews every report within 24
                hours and acts on verified reports by removing the offending content, removing the viewer&apos;s access,
                suspending the offending account, or permanently terminating the offending account, at AddOne&apos;s sole
                discretion. Accounts used to harass or abuse other users, or to publish prohibited content, will be removed
                without refund. AddOne may, at any time and without notice, remove content or restrict account access where
                necessary to protect users or comply with law.
              </LegalBodyCopy>
              <LegalBodyCopy>
                You agree that the license you grant AddOne over your submitted content (profile fields, avatar, habit name)
                includes the right to review, moderate, remove, and refuse to display that content if AddOne determines, in
                its reasonable judgment, that the content is objectionable or violates these terms.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Service changes, updates, and support boundaries</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                AddOne may change features, firmware behavior, service integrations, pricing, or availability as the product
                evolves. Some launch or beta features may be experimental, incomplete, changed later, or removed entirely.
              </LegalBodyCopy>
              <LegalBodyCopy>
                We do not promise uninterrupted availability, error-free operation, permanent compatibility with every device,
                or that the service will achieve any personal, commercial, athletic, productivity, or health-related result.
              </LegalBodyCopy>
              <LegalBodyCopy>
                AddOne may require app, firmware, or backend updates in order to keep the service functioning. Support is
                provided on a reasonable-efforts basis for launch. AddOne does not provide a guaranteed response time, service
                level agreement, or emergency, health, or safety response channel.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Disclaimers</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                AddOne is an experiment and a personal project. You build and use a board at your own risk, and you should
                check everything yourself. To the maximum extent allowed by law, AddOne is provided &quot;as is&quot; and
                &quot;as available&quot;, without
                warranties of merchantability, fitness for a particular purpose, title, non-infringement, or uninterrupted
                performance.
              </LegalBodyCopy>
              <LegalBodyCopy>
                AddOne is not a medical device, emergency service, monitoring system, or life-safety system. Do not rely on it
                where failure, delay, inaccurate state, or data loss could cause harm, injury, or property damage.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Liability limits, indemnity, suspension, and termination</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                To the maximum extent allowed by law, AddOne and its operators are not liable for indirect, incidental,
                special, consequential, exemplary, or punitive damages, or for lost data, lost profits, lost business, or
                device, network, or service downtime.
              </LegalBodyCopy>
              <LegalBodyCopy>
                To the maximum extent allowed by law, AddOne&apos;s total liability arising out of or related to the app and
                related services will not exceed the greater of the amount you paid directly to AddOne for the product or
                service giving rise to the claim during the 12 months before the event giving rise to the claim, or US$100.
              </LegalBodyCopy>
              <LegalBodyCopy>
                You agree to indemnify and hold harmless AddOne and its operators from third-party claims, losses, damages,
                liabilities, and expenses arising from your unlawful use of the service, your breach of these terms, or your
                content or conduct in the app or related services.
              </LegalBodyCopy>
              <LegalBodyCopy>
                AddOne may suspend or restrict access if necessary for security, abuse prevention, maintenance, legal
                compliance, unpaid commerce obligations, or protection of the service and other users.
              </LegalBodyCopy>
              <LegalBodyCopy>
                You can start account deletion from Profile {` > `}Support{` > `}Delete account in the app. If you cannot sign
                in, contact support@justadd.one from the email address tied to your AddOne account.
              </LegalBodyCopy>
              <LegalBodyCopy>
                AddOne may also terminate your access if you materially breach these terms or use the service in a way that
                creates legal, security, or operational risk. Sections that by their nature should survive termination,
                including ownership, content license, disclaimers, liability limits, indemnity, and governing law, will
                survive.
              </LegalBodyCopy>
            </View>
          </LegalCard>

          <LegalCard>
            <LegalSectionTitle>Governing law, venue, export, and updates</LegalSectionTitle>
            <View style={{ gap: 10 }}>
              <LegalBodyCopy>
                These terms are governed by the laws of the State of California, without regard to conflict-of-law rules.
                Unless applicable law requires otherwise, disputes arising from these terms or your use of AddOne must be
                brought in the state or federal courts located in Los Angeles County, California, and you consent to that
                forum.
              </LegalBodyCopy>
              <LegalBodyCopy>
                You may not use AddOne if you are located in a country or region subject to a U.S. embargo or if you are on a
                U.S. government list of prohibited or restricted parties.
              </LegalBodyCopy>
              <LegalBodyCopy>
                We may update these terms as the product evolves. Continued use after a terms update means you accept the
                revised terms. Where appropriate, AddOne may require you to review and reaccept the updated terms before you
                continue using the service.
              </LegalBodyCopy>
            </View>
          </LegalCard>
        </LegalPage>
      </ScreenSection>
    </ScreenScrollView>
  );
}
