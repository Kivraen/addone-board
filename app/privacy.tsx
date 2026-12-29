import { Text, View } from "react-native";

import { LegalBodyCopy, LegalBullet, LegalCard, LegalPage, LegalSectionTitle } from "@/components/app/legal-page";
import { ADDONE_PRIVACY_LAST_UPDATED_LABEL } from "@/constants/legal";
import { theme } from "@/constants/theme";
import { askAboutMeasuring, canMeasure } from "@/lib/measure";

export default function PrivacyPolicyRoute() {
  return (
    <LegalPage
      fallbackHref="/settings"
      intro="This privacy policy explains what account, device, analytics, and support data AddOne uses to run the app, the board, and related services."
      title="Privacy policy"
      updated={ADDONE_PRIVACY_LAST_UPDATED_LABEL}
        >
      <LegalCard>
        <LegalSectionTitle>Who operates AddOne</LegalSectionTitle>
        <View style={{ gap: 10 }}>
          <LegalBodyCopy>
            AddOne is a personal project run by one person in Los Angeles, California. That person runs the app, the board
            services and the website, and decides how your data is used (the “controller” under European law). For privacy,
            support, access, correction, or deletion questions, contact support@justadd.one.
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
            AddOne in a browser uses the same account and data. It keeps you signed in with data stored in your browser. To open faster, AddOne also keeps a copy of your boards on your phone or in your browser. Signing out removes it.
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
            The iPhone app sends crash and diagnostic data to Sentry so we can find and fix failures. It does not count how
            you use it. Versions up to 2.0.1 also sent steps such as app opens, sign-in, board setup, day toggles and
            firmware updates to PostHog, with your user ID. The app does not forward support-body text into crash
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
            If you turn on notifications in the iPhone app, we store the address Apple gives your iPhone
            for them, its time zone, the kinds you chose, which ones were sent, when and about whom, and
            the cheers you send. Apple delivers them and handles what is in them: a text that can name
            people you follow, or who follow, cheer or nudge you, the words of a nudge, never your habit, and AddOne’s internal IDs of
            your board and of the people you can cheer. The person you cheer sees your name. We delete the
            address when you sign out or when the app hasn’t been opened on that phone for 180 days, and
            the record of what was sent and cheered after 120 days.
          </LegalBodyCopy>
          <LegalBodyCopy>
            Home Screen and Lock Screen widgets can update while the app is closed. For that we store a key
            that only opens what your widgets show, your iPhone’s time zone and the address Apple gives your
            widgets, also when notifications are off. Apple only delivers the hint to look again, without
            anything about you or your habit in it. We delete them when you sign out, or when neither the app nor
            a widget has asked us for 180 days.
          </LegalBodyCopy>
          <LegalBodyCopy>
            If you and someone else follow each other, each can nudge the other with a short message on a
            day that isn’t done yet. We store the message, who sent it to whom, the board and the day, and
            delete them after 120 days or with either account. Only the two of you see the message, and it
            can appear on the phone of the person nudged. People who follow each other with the person nudged,
            and whoever nudged that board, can see in the app that it blinks and how many friends nudged it,
            but not who or what they wrote, though a color you chose can give you away. Whoever nudged also sees whether that board blinks,
            is offline, or was pressed to stop the light. People who follow each other also see in the app when the other’s board is offline. We read the message
            only if they report it; it then stays with the report. The sender is told once that day is checked in. If you choose a color for your nudges and cheers,
            we store it with your account and with each one you send.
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
            Open-ended survey answers are not sent to analytics.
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
        <LegalSectionTitle>Why we may use it</LegalSectionTitle>
        <View style={{ gap: 10 }}>
          <LegalBodyCopy>
            European and UK law asks for a legal reason for each use. Ours are:
          </LegalBodyCopy>
          <LegalBullet>To give you what you signed up for: your account, your boards, People, sign-in codes and answers to your messages.</LegalBullet>
          <LegalBullet>
            Our legitimate interest in keeping AddOne safe and working: error reports, abuse limits, reports about people,
            backups, learning from feedback, and optional emails to accounts made before they were off from the start. You
            can object to this.
          </LegalBullet>
          <LegalBullet>
            Your consent: Google Analytics where we ask first, and optional emails and notifications if you turned them on. You
            can take it back at any time.
          </LegalBullet>
          <LegalBullet>The law, when it requires us to keep or hand over something.</LegalBullet>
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
            AddOne asks for permission to send notifications if you choose to turn them on.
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
            We do not sell personal data, and AddOne does not use cross-app advertising tracking. These companies handle
            data for us, each only for its part:
          </LegalBodyCopy>
          <LegalBullet>Supabase: the database, sign-in and profile pictures.</LegalBullet>
          <LegalBullet>Hostinger: the server your board connects to, the website, AddOne in a browser and the nightly backups.</LegalBullet>
          <LegalBullet>Resend: sends the sign-in codes to your email address.</LegalBullet>
          <LegalBullet>Brevo: sends optional emails, and problem reports to us.</LegalBullet>
          <LegalBullet>Google: our mailbox, and Google Analytics as described above.</LegalBullet>
          <LegalBullet>Apple: delivers notifications to your iPhone, if you turned them on.</LegalBullet>
          <LegalBullet>Sentry: error reports.</LegalBullet>
          <LegalBullet>Tally: surveys.</LegalBullet>
          <LegalBullet>PostHog: only from the iPhone app up to version 2.0.1.</LegalBullet>
          <LegalBodyCopy>
            Like any server, theirs and ours see the internet (IP) address you or your board connects from.
          </LegalBodyCopy>
          <LegalBodyCopy>
            The database is in the United States. The companies above may also handle data in other countries where they
            work. If you live elsewhere, your data goes to the United States, where privacy law may protect you less than at
            home.
          </LegalBodyCopy>
          <LegalBodyCopy>
            We may also disclose information where reasonably necessary to protect the service, investigate abuse or
            fraud, enforce our terms, comply with law, or respond to lawful requests.
          </LegalBodyCopy>
          <LegalBodyCopy>
            Each board is shown to everyone or hidden. Boards from before People stay hidden until you say yes. A new
            board can be shown from the start; the app tells you when it is. You can change it in the board's settings.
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
            To prevent abuse, we keep a list of your actions in People, such as searches and follows, for 30 days, without
            the words you search for.
          </LegalBodyCopy>
          <LegalBodyCopy>
            We make encrypted backups of the database and profile pictures every night. Something you delete can stay in
            these backups for up to 30 days, and is then gone from them too. Before larger updates we also make separate
            copies by hand, which we may keep longer, until we no longer need them to repair the service.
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
            Please write from the email address on your account, so we know it is you. We answer within one month, and it
            is free.
          </LegalBodyCopy>
          <LegalBodyCopy>
            Notifications are off until you turn them on. You can choose each kind in Settings {` > `}General {` > `}Notifications, or turn
            them all off in your iPhone’s settings.
          </LegalBodyCopy>
          <LegalBodyCopy>
            You can stop nudges in Settings, General, with “Let friends nudge me”. While “Hide offensive words” is on there,
            messages with such words show only after a tap, and not on your lock screen.
          </LegalBodyCopy>
          <LegalBodyCopy>
            Optional emails are off for new accounts. Accounts made earlier keep their setting. You can turn them on or off,
            all or by category, in Settings {` > `}General {` > `}Emails. Every Brevo-powered email also includes
            unsubscribe or manage-preferences links. Those preference links are intentionally long-lived because they only
            manage optional AddOne email settings. Sign-in codes, account security messages, and legally required service
            notices are not controlled by those marketing or lifecycle preferences.
          </LegalBodyCopy>
          <LegalBodyCopy>
            If you want to delete your account and you can still sign in, start the request inside the app from Profile
            {` > `}Delete account. If you cannot sign in, email support from the address tied to
            your AddOne account so we can verify and process the request.
          </LegalBodyCopy>
          <LegalBodyCopy>
            In the European Union and the UK you can also ask us to limit a use or object to it, and you can complain to
            your data protection authority.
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
