import { LegalBodyCopy, LegalCard, LegalPage, LegalSectionTitle } from "@/components/app/legal-page";
import { ADDONE_LEGAL_LAST_UPDATED_LABEL } from "@/constants/legal";

// The same words as web/site/pages/terms.html (tests/legal-texts.test.mjs).
export default function TermsRoute() {
  return (
    <LegalPage
      fallbackHref="/settings"
      intro="These terms govern your use of the AddOne app, the AddOne board, the website, and related services."
      title="Terms of use"
      updated={ADDONE_LEGAL_LAST_UPDATED_LABEL}
    >
      <LegalCard>
        <LegalSectionTitle>In plain words</LegalSectionTitle>
        <LegalBodyCopy>
          AddOne is a personal project, shared as it is. It was made by one person with a lot of help from AI. Some
          parts are well tested, others are not, and there will be mistakes.
        </LegalBodyCopy>
        <LegalBodyCopy>
          You build, change and use a board at your own risk, and it is up to you to check that it is safe. Nobody has
          certified the design. There is no warranty, and as far as the law allows, the maker is not liable for any
          injury, damage or loss.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne is free. We don’t sell boards, kits or parts.
        </LegalBodyCopy>
        <LegalBodyCopy>
          You are welcome to change the firmware, the 3D model and everything else, and to make your own version. The
          licenses that come with the files say how you can share it.
        </LegalBodyCopy>
        <LegalBodyCopy>
          The rest of this page gives the details, mostly for the app and your account.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Who runs AddOne, who can use it, and your account</LegalSectionTitle>
        <LegalBodyCopy>
          AddOne is run by one person in Los Angeles, California. For questions, complaints, or claims, contact
          support@justadd.one.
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
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Boards, updates, and your responsibilities</LegalSectionTitle>
        <LegalBodyCopy>
          A board counts days on its own, without an account. The app, People, and updates over the internet need an
          account, a working internet connection, the services of other companies, and current software. You can also
          start one habit in the app without a board.
        </LegalBodyCopy>
        <LegalBodyCopy>
          A board in an account can install our firmware updates by itself, from firmware 2.2.1 on. An update can change
          how the board works. To decide each time yourself, turn off Automatic updates in the board’s settings, under
          Firmware. If you changed the firmware yourself, the guide on GitHub says how to keep our updates from
          replacing it.
        </LegalBodyCopy>
        <LegalBodyCopy>
          You are responsible for using supported devices, keeping your environment reasonably secure, following setup
          instructions, maintaining access to the email address tied to the account, and not relying on AddOne for any
          critical, hazardous, or high-risk use.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Links to shops in our parts list are only there to help. What you buy there is between you and the shop. If
          AddOne ever sells something, it will come with its own terms.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Emails</LegalSectionTitle>
        <LegalBodyCopy>
          AddOne emails you what your account needs: sign-in codes, security messages, and answers about your account or
          your requests. These are service messages, and you can’t turn them off.
        </LegalBodyCopy>
        <LegalBodyCopy>
          All other emails are optional: board progress, habit tips, product news, first steps, and invitations to a
          survey. For a new account they are off until you turn them on. An older account keeps the choice it had. We
          aren’t sending any of these at the moment. You can change your choice any time in the app’s settings, under
          Emails, or with the links in the emails.
        </LegalBodyCopy>
        <LegalBodyCopy>
          The Privacy Policy says what we and Brevo, the service that sends these emails, store about them, and what
          happens with answers to a survey.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Analytics</LegalSectionTitle>
        <LegalBodyCopy>
          Our website, the setup page and AddOne in a browser use Google Analytics to count visits and button presses,
          so we can see what works and what doesn’t. The iPhone app doesn’t use it. We don’t send it your name, email,
          habit or anything you type. It runs, and sets cookies, only if you say yes. You can change your choice at any
          time on the Privacy page, which has the details, and AddOne works the same either way.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>License, profile content, and acceptable use</LegalSectionTitle>
        <LegalBodyCopy>
          AddOne grants you a limited, revocable, non-exclusive, non-transferable right to use the app and related
          services for their intended personal or internal use. AddOne and its licensors keep all rights, title, and
          interest in the app, firmware, service, branding, and related materials. Code, models and guides published on
          GitHub follow the licenses there, and those win where they differ from this page.
        </LegalBodyCopy>
        <LegalBodyCopy>
          You keep ownership of the profile details, avatar images, nudges, feedback, and other content you submit, but
          you grant AddOne a non-exclusive, worldwide, royalty-free license to host, store, reproduce, adapt, display,
          and share that content as needed to operate the app, People, support, and related services.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Do not use AddOne to break the law, harm other people, bypass security, interfere with device operation, copy
          or reverse engineer protected parts of the service except where the law or the license of the files clearly
          allows it, or access another user’s account, board, or data without authorization.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Zero tolerance for objectionable content and abuse</LegalSectionTitle>
        <LegalBodyCopy>
          AddOne has zero tolerance for objectionable content and abusive behavior in any part of the app that reaches
          other users, including profile display name, username, avatar image, habit name shown to other people, and the
          messages of nudges. Prohibited content includes, without limitation: sexual or pornographic material;
          harassment, bullying, stalking, or targeted abuse; hate speech or content that attacks a person or group on
          the basis of race, ethnicity, national origin, religion, disability, sex, gender identity, sexual orientation,
          age, or serious disease; threats of violence or self-harm; promotion of illegal activity; impersonation; spam;
          and any content that violates another person’s rights.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Users may report objectionable content or abusive behavior from inside the app (tap Report on a person’s page,
          in your list of people or beside a nudge you got, or email support@justadd.one). We look at reports as soon as
          we can, usually within 24 hours. AddOne acts on verified reports by removing the offending content, removing
          the viewer’s access, suspending the offending account, or permanently terminating the offending account, at
          AddOne’s sole discretion. Accounts used to harass or abuse other users, or to publish prohibited content, will
          be removed. AddOne may, at any time and without notice, remove content or restrict account access where
          necessary to protect users or comply with law.
        </LegalBodyCopy>
        <LegalBodyCopy>
          You agree that the license you grant AddOne over your submitted content (profile fields, avatar, habit name,
          nudges) includes the right to review, moderate, remove, and refuse to display that content if AddOne
          determines, in its reasonable judgment, that the content is objectionable or violates these terms.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Service changes, updates, and support boundaries</LegalSectionTitle>
        <LegalBodyCopy>
          AddOne may change features, firmware behavior, connected services, or availability at any time. Some features
          may be experimental, incomplete, changed later, or removed entirely.
        </LegalBodyCopy>
        <LegalBodyCopy>
          We do not promise uninterrupted availability, error-free operation, permanent compatibility with every device,
          or that the service will achieve any personal, commercial, athletic, productivity, or health-related result.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne may require app, firmware, or backend updates in order to keep the service functioning. We help as well
          as we can. AddOne does not provide a guaranteed response time, service level agreement, or emergency, health,
          or safety response channel.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne is a personal project and may end one day. If we close it, we try to tell you at least 30 days before,
          by email or in the app. Until then you can ask us for a copy of your data. Afterwards we delete the accounts
          and their data. A board keeps counting days on its own; the app, People and updates stop. The files stay on
          GitHub.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Disclaimers</LegalSectionTitle>
        <LegalBodyCopy>
          AddOne is a personal project, shared for free with anyone who wants it. In this section, “AddOne” means all of
          it: the design, the 3D files, the parts lists, guides, pictures and videos, the firmware, the app, the website
          and the services, and also versions that you or others have changed.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Building a board involves electricity, heat, sharp tools and 3D printing. A mistake, an unsuitable or faulty
          part, or an error in the design, the guide or the software can cause a short circuit, a fire, an injury or
          damage to property. You decide whether you can do this safely. You are responsible for your parts, your tools
          and your work, for checking the finished board, and for following the rules where you live. If you are not
          sure about a step, ask someone who knows electronics, or don’t build it.
        </LegalBodyCopy>
        <LegalBodyCopy>
          You build, change and use AddOne at your own risk, and you accept these risks. If you give a board to someone
          else, tell them so too.
        </LegalBodyCopy>
        <LegalBodyCopy>
          To the maximum extent allowed by law, AddOne is provided “as is” and “as available”, without warranties of any
          kind, express or implied, including warranties of safety, accuracy, merchantability, fitness for a particular
          purpose, title, non-infringement, or uninterrupted performance.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne is not a medical device, emergency service, monitoring system, or life-safety system. Do not rely on it
          where failure, delay, inaccurate state, or data loss could cause harm, injury, or property damage.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Liability limits, indemnity, suspension, and termination</LegalSectionTitle>
        <LegalBodyCopy>
          To the maximum extent allowed by law, the maker and operator of AddOne, and everyone who contributed to it,
          are not liable for any injury, death, damage to property, or other loss that comes from building, changing,
          using, sharing, or relying on AddOne. This also applies if the cause is an error in AddOne or negligence on
          their part.
        </LegalBodyCopy>
        <LegalBodyCopy>
          To the same extent, they are not liable for indirect, incidental, special, consequential, exemplary, or
          punitive damages, or for lost data, lost profits, lost business, or device, network, or service downtime.
        </LegalBodyCopy>
        <LegalBodyCopy>
          If they are liable anyway, then to the maximum extent allowed by law their total liability arising out of or
          related to AddOne will not exceed the greater of the amount you paid directly to AddOne for the product or
          service giving rise to the claim during the 12 months before the event giving rise to the claim, or US$100.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Some liability can’t be excluded by law, such as for intent or gross negligence, and in some countries for
          injuries or toward consumers. These terms don’t exclude it, and they don’t take away rights that the law gives
          you as a consumer.
        </LegalBodyCopy>
        <LegalBodyCopy>
          You agree to indemnify and hold harmless AddOne and its operators from third-party claims, losses, damages,
          liabilities, and expenses arising from your unlawful use of the service, your breach of these terms, or your
          content or conduct in the app or related services.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne may suspend or restrict access if necessary for security, abuse prevention, maintenance, legal
          compliance, or protection of the service and other users.
        </LegalBodyCopy>
        <LegalBodyCopy>
          To delete your account, open Profile in the app and choose Delete account. If you can’t sign in, contact
          support@justadd.one from the email address on your account.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne may also terminate your access if you materially breach these terms or use the service in a way that
          creates legal, security, or operational risk. Sections that by their nature should survive termination,
          including ownership, content license, disclaimers, liability limits, indemnity, and governing law, will
          survive.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Governing law, venue, export, and updates</LegalSectionTitle>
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
      </LegalCard>
    </LegalPage>
  );
}
