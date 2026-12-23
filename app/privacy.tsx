import { Text, View } from "react-native";

import { LegalBodyCopy, LegalBullet, LegalCard, LegalPage, LegalSectionTitle } from "@/components/app/legal-page";
import { ADDONE_LEGAL_LAST_UPDATED_LABEL } from "@/constants/legal";
import { theme } from "@/constants/theme";
import { askAboutMeasuring, canMeasure } from "@/lib/measure";

export default function PrivacyPolicyRoute() {
  return (
    <LegalPage
      fallbackHref="/profile"
      intro="This privacy policy explains what account, device, analytics, and support data AddOne uses to run the app, the board, and related services."
      title="Privacy policy"
      updated={ADDONE_LEGAL_LAST_UPDATED_LABEL}
        >
      <LegalCard>
        <LegalSectionTitle>Who operates AddOne</LegalSectionTitle>
        <View style={{ gap: 10 }}>
          <LegalBodyCopy>
            AddOne operates the app, the AddOne board services, and the related website from Los Angeles, California. For
            privacy, support, access, correction, or deletion questions, contact support@justadd.one.
          </LegalBodyCopy>
          <LegalBodyCopy>
            AddOne is intended for adults 18 and older and is not directed to children. AddOne does not knowingly collect
            personal information from children under 13. If you believe a child provided information to AddOne, contact
            support@justadd.one and we will delete the account or information where required.
          </LegalBodyCopy>
        </View>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>What we collect</LegalSectionTitle>
        <View style={{ gap: 10 }}>
          <LegalBodyCopy>
            AddOne collects account and profile information such as your email address, user ID, first name, last name,
            display name, username, and optional avatar image so the app can sign you in, identify your account, and power
            the profile and friends surfaces.
          </LegalBodyCopy>
          <LegalBodyCopy>
            AddOne also stores device membership information, board or runtime state, and related device records needed to
            show your devices, sync changes, support onboarding and recovery flows, and render shared-board features.
          </LegalBodyCopy>
          <LegalBodyCopy>
            A board you build works without an account, and then sends us nothing. Once added to your account, it sends
            the same data as any AddOne board: its ID, model, firmware version, habit, days, settings, connection times and
            how full its storage is. Your Wi-Fi password stays on the board.
          </LegalBodyCopy>
          <LegalBodyCopy>
            AddOne in a browser uses the same account and data. It keeps you signed in with data stored in your browser.
            When something fails, it can send an error report to Sentry.
          </LegalBodyCopy>
          <LegalBodyCopy>
            Our website, the setup page and AddOne in a browser can count visits and button presses with Google
            Analytics: the page or screen, the button, the setup step, whether a day was marked done or undone, the site
            or link you came from, your browser and device type, and your approximate location. We don’t send Google
            your name, email, account, habit, board, Wi-Fi details or anything you type. A random ID stays in cookies
            for up to 13 months, and Google Analytics keeps the details of each visit for up to 14 months. It never runs
            if your browser sends a Global Privacy Control signal. Otherwise it runs from the start if your browser’s
            time zone is in the United States, and everywhere else only if you say yes. We don’t use its advertising
            features.
          </LegalBodyCopy>
          {canMeasure ? (
            <Text
              accessibilityRole="button"
              onPress={askAboutMeasuring}
              style={{ color: theme.colors.textPrimary, fontSize: 16, lineHeight: 24, textDecorationLine: "underline" }}
            >
              Change my analytics choice
            </Text>
          ) : null}
          <LegalBodyCopy>
            The iPhone app sends a curated stream of product interaction events to PostHog and crash or diagnostic data to Sentry
            so we can understand app opens, sign-in and onboarding progress, day toggles, firmware updates, reliability
            issues, and launch-blocking failures. The app does not forward support-body text into analytics or crash
            reporting.
          </LegalBodyCopy>
          <LegalBodyCopy>
            An error report holds the error message, the screen it happened on, the app version, details about your device
            or browser, and your user ID. Before an error the app has caught is sent, it removes email addresses, board IDs
            and quoted text from the message.
          </LegalBodyCopy>
          <LegalBodyCopy>
            If you use Report a problem, we store what you write with the app version, your device or browser, your boards’
            firmware versions, whether they are online, and the last error the app showed. It is emailed to our support
            address through Brevo together with your email address, so we can answer. We may use AI tools to read and sort
            reports. The stored copy is deleted after 180 days, or with your account; the email may be kept longer.
          </LegalBodyCopy>
          <LegalBodyCopy>
            If you contact support, we keep the messages and account or device details you send to us. If you start account
            deletion in the app, we also store the deletion request record and follow-up status needed to process that
            request. We also store the version and acceptance timestamps for the Terms of Use and Privacy Policy you accept
            during sign-in or later required reacceptance.
          </LegalBodyCopy>
          <LegalBodyCopy>
            AddOne stores email preference and lifecycle records so we can send optional onboarding, habit tips,
            board progress, and product update emails through Brevo. Those records may include your email address,
            internal account identifiers, preference flags, first habit timing, delivery status, opens, link clicks,
            unsubscribe status, bounce or complaint status, and similar operational metadata. Brevo may retain
            transactional email delivery, open, and click logs linked to your recipient address, account, or email.
            AddOne does not currently subscribe to or store Brevo open/click webhook events in Supabase; AddOne stores
            delivery and suppression events such as request, delivered, deferred, bounce, blocked, invalid, spam, and
            unsubscribe. For board-progress emails, AddOne may send Brevo derived progress categories or summary counts,
            such as green, red, inactive, mixed, restart, active days, completed weeks, and weekly target. AddOne does not
            need to send raw habit names to Brevo for this email flow.
          </LegalBodyCopy>
          <LegalBodyCopy>
            If you answer an AddOne feedback survey, Tally may host the form, email AddOne a notification, and send AddOne
            your response through a signed webhook. AddOne may store the response, a random feedback token, survey stage,
            source, follow-up preference, and related operational context so we can read, organize, and improve the
            product. Feedback links include the token, survey stage, and source, and expire after about 180 days.
            Open-ended survey answers are not sent to PostHog.
          </LegalBodyCopy>
          <LegalBodyCopy>
            As AddOne evolves, we may add related lifecycle messages, feedback forms, preference categories, product updates,
            board-progress summaries, or personalization based on your app and board activity. If a future feature materially
            changes what data is collected or how it is used, AddOne may update this policy and require reacceptance where
            appropriate.
          </LegalBodyCopy>
        </View>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>How we use it</LegalSectionTitle>
        <View style={{ gap: 10 }}>
          <LegalBullet>Run the signed-in app, authenticate your account, and keep your account connected to your devices.</LegalBullet>
          <LegalBullet>Sync board state, profile updates, shared-board visibility, and support history across the app and backend.</LegalBullet>
          <LegalBullet>Measure launch-critical flows, investigate crashes, improve reliability, and debug real app failures.</LegalBullet>
          <LegalBullet>Send onboarding, habit tips, board progress, and product update emails when your preferences allow them.</LegalBullet>
          <LegalBullet>Read and act on survey responses, direct replies, support messages, and product feedback.</LegalBullet>
          <LegalBullet>Protect the service, detect abuse or fraud, and respond to account deletion or support requests.</LegalBullet>
        </View>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Permissions and device access</LegalSectionTitle>
        <View style={{ gap: 10 }}>
          <LegalBodyCopy>
            AddOne asks for photo library access if you choose a profile avatar from your device.
          </LegalBodyCopy>
          <LegalBodyCopy>
            AddOne asks for camera access if you choose to take a profile photo inside the app.
          </LegalBodyCopy>
          <LegalBodyCopy>
            AddOne uses local-network access during device onboarding, setup, and recovery so the app can communicate with
            your AddOne hardware on the same network.
          </LegalBodyCopy>
        </View>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Service providers, sharing, and social visibility</LegalSectionTitle>
        <View style={{ gap: 10 }}>
          <LegalBodyCopy>
            We do not sell personal data, and AddOne does not use cross-app advertising tracking. Service providers such as
            Supabase, PostHog, Google Analytics, Sentry, Brevo, Tally, hosting providers, website providers, and email or support tooling may
            process data on our behalf so the product can function, stay stable, communicate with users, collect feedback,
            and support launch operations.
          </LegalBodyCopy>
          <LegalBodyCopy>
            We may also disclose information where reasonably necessary to protect the service, investigate abuse or
            fraud, enforce our terms, comply with law, or respond to lawful requests.
          </LegalBodyCopy>
          <LegalBodyCopy>
            Each board is shown to everyone or hidden. Boards from before People stay hidden until you say yes. A new
            board can be shown from the start; the app tells you when it is. You can change it in each board’s settings.
          </LegalBodyCopy>
          <LegalBodyCopy>
            Anyone signed in to AddOne can find a shown board by name or habit and follow it without asking. They see your
            name, username, photo, habit, goal, colors, days, start date and when the board was last active. People you
            follow see your name, username and photo, and can also see your hidden boards, until you stop following them.
            Hiding a board keeps its followers; you can remove or block them. Friends you connected with by share code
            keep seeing the board you shared, your full profile and the board’s technical details.
          </LegalBodyCopy>
          <LegalBodyCopy>
            We keep who you follow and block, and the reports you send, so these features work and we can act on reports.
          </LegalBodyCopy>
          <LegalBodyCopy>
            Avatar images are stored and delivered in the format needed to display them inside the app.
          </LegalBodyCopy>
        </View>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Retention and security</LegalSectionTitle>
        <View style={{ gap: 10 }}>
          <LegalBodyCopy>
            AddOne keeps account, profile, device, and board records for as long as they are needed to operate the service
            and support your account. Observability and diagnostic data is kept for reliability, debugging, abuse
            prevention, and security review. Support and deletion-request records are kept for as long as reasonably needed
            to resolve the request, enforce our terms, and meet legal or operational obligations.
          </LegalBodyCopy>
          <LegalBodyCopy>
            AddOne uses administrative, technical, and service-provider controls intended to protect data, but no system is
            perfectly secure and no transmission or storage method can be guaranteed to be completely safe.
          </LegalBodyCopy>
          <LegalBodyCopy>
            Some records may still need to be retained after an account-deletion request or after deletion is completed for
            security, fraud prevention, accounting, dispute handling, required opt-out handling, vendor deletion proof, or
            other legal obligations. When AddOne queues deletion with an email provider such as Brevo, it may briefly retain
            the account email only as needed to delete or suppress that vendor contact, then retain a hash or operational
            proof of the deletion request.
          </LegalBodyCopy>
        </View>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Your choices</LegalSectionTitle>
        <View style={{ gap: 10 }}>
          <LegalBodyCopy>
            You can review or change parts of your profile from inside the app. You can also contact AddOne at
            support@justadd.one about access, export, correction, deletion, support, or privacy questions.
          </LegalBodyCopy>
          <LegalBodyCopy>
            Non-service emails are enabled by default when you accept these terms, but you can turn off all non-service
            email or individual categories from Profile {` > `}Email preferences. Every Brevo-powered email also includes
            unsubscribe or manage-preferences links. Those preference links are intentionally long-lived because they only
            manage optional AddOne email settings. Sign-in codes, account security messages, and legally required service
            notices are not controlled by those marketing or lifecycle preferences.
          </LegalBodyCopy>
          <LegalBodyCopy>
            If you want to delete your account and you can still sign in, start the request inside the app from Profile
            {` > `}Support{` > `}Delete account. If you cannot sign in, email support from the address tied to
            your AddOne account so we can verify and process the request.
          </LegalBodyCopy>
          <LegalBodyCopy>
            California residents can use the same support address to request access, correction, deletion, or information
            about personal information. AddOne does not sell personal information or share it for cross-context behavioral
            advertising.
          </LegalBodyCopy>
        </View>
      </LegalCard>
    </LegalPage>
  );
}
