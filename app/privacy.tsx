import { Text } from "react-native";

import { LegalBodyCopy, LegalBullet, LegalCard, LegalPage, LegalSectionTitle } from "@/components/app/legal-page";
import { ADDONE_PRIVACY_LAST_UPDATED_LABEL } from "@/constants/legal";
import { theme } from "@/constants/theme";
import { askAboutMeasuring, canMeasure } from "@/lib/measure";

// The same words as web/site/pages/privacy.html (tests/legal-texts.test.mjs).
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
        <LegalBodyCopy>
          AddOne is a personal project run by one person in Los Angeles, California. That person runs the app, the board
          services and the website, and decides how your data is used (the “controller” under European law). For
          privacy, support, access, correction, or deletion questions, contact support@justadd.one.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne is intended for adults 18 and older and is not directed to children. AddOne does not knowingly collect
          personal information from children under 13. If you believe a child provided information to AddOne, contact
          support@justadd.one and we will delete the account or information where required.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>What we collect</LegalSectionTitle>
        <LegalBodyCopy>
          For your account we store your email address, a user ID, your first and last name, your username, and a photo
          if you add one. We need them to sign you in and to show you to the people you share with.
        </LegalBodyCopy>
        <LegalBodyCopy>
          For each board we store who it belongs to, its habit, days, settings, time zone and technical state, so the
          app can show it and change it. You can also start one habit in the app without a board. We store it in the
          same way.
        </LegalBodyCopy>
        <LegalBodyCopy>
          A board you build works without an account, and then sends us nothing. Once added to your account, it sends
          the same data as any AddOne board: its ID, model, firmware version, habit, days, settings, connection times
          and how full its storage is. Your Wi-Fi password stays on the board.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne in a browser uses the same account and data. It keeps you signed in with data stored in your browser.
          To open faster, AddOne also keeps a copy of your boards, and of the boards you follow, on your phone or in
          your browser. Signing out removes it. When something fails, it can send an error report to Sentry.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Your own drawings, the colors you mixed for them, and the order you gave boards and people are kept only on
          that phone or in that browser. They stay there when you sign out, until you remove the app or clear the
          browser’s data. A drawing you put on a board reaches it through our server, which deletes its copy about 7
          days later.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Our website, the setup page and AddOne in a browser can count visits and button presses with Google Analytics:
          the page or screen, the button, the file you download, how long a page was open, the setup step, whether a day
          was marked done or undone, the site or link you came from, your browser and device type, and your approximate
          location. We don’t send Google your name, email, account, habit, board, Wi-Fi details or anything you type. A
          random ID stays in cookies for up to 13 months, and Google Analytics keeps the details of each visit for up to
          14 months. It runs only if you say yes, and never if your browser sends a Global Privacy Control signal. We don’t use its advertising features. How Google handles this data is on policies.google.com/technologies/partner-sites.
        </LegalBodyCopy>
        {canMeasure ? (
          <Text
            accessibilityRole="button"
            onPress={askAboutMeasuring}
            style={{ color: theme.colors.textPrimary, fontSize: 16, lineHeight: 24, textDecorationLine: "underline" }}
          >
            Change my cookie choice
          </Text>
        ) : null}
        <LegalBodyCopy>
          The iPhone app sends crash and diagnostic data to Sentry so we can find and fix failures. It does not count
          how you use it. Versions up to 2.0.1 still send steps such as app opens, sign-in, board setup, day toggles and
          firmware updates to PostHog, with your user ID. What you write to support is not part of any of this.
        </LegalBodyCopy>
        <LegalBodyCopy>
          An error report holds the error message, the screen it happened on, the app version, details about your device
          or browser, and your user ID. Before an error the app has caught is sent, it removes email addresses, board
          IDs and quoted text from the message.
        </LegalBodyCopy>
        <LegalBodyCopy>
          If you use Report a problem, we store what you write with the app version, your device or browser, your
          boards’ firmware versions, whether they are online, and the last error the app showed. It is emailed to our
          support address through Brevo together with your email address, so we can answer. We may use AI tools to read
          and sort reports. The stored copy is deleted after 180 days, or with your account; the email may be kept
          longer.
        </LegalBodyCopy>
        <LegalBodyCopy>
          If you turn on notifications in the iPhone app, we store the address Apple gives your iPhone for them, its
          time zone, the kinds you chose, and which ones were sent, when and about whom. Apple delivers them and handles
          what is in them: a text that can name people you follow, or who follow, cheer or nudge you, the words of a
          nudge, never your habit, and AddOne’s internal IDs of your board and of the people you can cheer. We delete
          the address when you sign out or when the app hasn’t been opened on that phone for 180 days, and the record of
          what was sent after 120 days.
        </LegalBodyCopy>
        <LegalBodyCopy>
          When you cheer someone, we store who cheered whom, the board, the day and the color, and delete it after 120
          days or with either account. The person you cheer sees your name, username and photo.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Home Screen and Lock Screen widgets of the iPhone app can update while the app is closed. For that we store a
          key that only opens what your widgets show, your iPhone’s time zone and the address Apple gives your widgets,
          also when notifications are off. Apple only delivers the hint to look again, without anything about you or
          your habit in it. We delete them when you sign out, or when neither the app nor a widget has asked us for 180
          days.
        </LegalBodyCopy>
        <LegalBodyCopy>
          When two people follow each other, each can nudge the other with a short message on a day that isn’t done yet.
          We store the message, who sent it to whom, the board and the day, and delete them after 120 days or with
          either account. Only the two of you see the message. This works in the iPhone app from version 2.9.0 on, and
          Apple delivers it to the phone of the person nudged if they turned on notifications. People who follow each
          other with the person nudged, and whoever nudged that board, can see in the app that it blinks and how many
          friends nudged it, but not who or what they wrote, though a color you chose can give you away. Whoever nudged
          also sees whether that board blinks, is offline, or was pressed to stop the light. People who follow each
          other also see in the app when the other’s board is offline. We read the message only if they report it; it
          then stays with the report. The sender is told once that day is checked in. If you choose a color for your
          nudges and cheers, we store it with your account and with each one you send.
        </LegalBodyCopy>
        <LegalBodyCopy>
          If you contact support, we keep your messages and the details you send with them. If you delete your account,
          we store the request until it is done. We also store which version of the Terms of Use and of this policy you
          accepted, and when.
        </LegalBodyCopy>
        <LegalBodyCopy>
          We store which optional emails you want: first steps, habit tips, board progress and product news. We aren’t
          sending any of these at the moment. When we send one, Brevo gets your email address, your choices, an internal
          code for your account and, for board progress, a summary such as active days, completed weeks and your weekly
          goal. It doesn’t get the name of your habit. Brevo also records whether an email was opened and which links
          were pressed. We store only whether it arrived, bounced or was marked as spam, and whether you unsubscribed.
        </LegalBodyCopy>
        <LegalBodyCopy>
          The “Want a kit?” form on our home page has its own short page, justadd.one/kit-list.
        </LegalBodyCopy>
        <LegalBodyCopy>
          If you answer one of our surveys, Tally hosts the form and sends us your answers. We store them with a random
          code from the link, where the link came from, and whether we may write back. Links to surveys end after about
          180 days. Your answers are not sent to analytics.
        </LegalBodyCopy>
        <LegalBodyCopy>
          If AddOne starts to collect something new or to use it in another way, we change this page first. For a big
          change, the app asks you to accept it again.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Cookies and your browser</LegalSectionTitle>
        <LegalBodyCopy>This is what AddOne keeps in your browser. We ask before we use cookies for counting. The rest is needed for what you do here, so we don’t ask for it.</LegalBodyCopy>
        <LegalBullet>addone_measure: a cookie with your answer, yes or no. It lasts 180 days, then we ask again.</LegalBullet>
        <LegalBullet>_ga and a second cookie that starts with _ga_: a random ID and the times of your visits, for Google Analytics. They are set only after a yes, last up to 13 months, and are deleted when you say no.</LegalBullet>
        <LegalBullet>Your sign-in: in AddOne in a browser until you sign out, on justadd.one/setup until you close the tab.</LegalBullet>
        <LegalBullet>The copy of your boards, your drawings, colors and orders, your settings on this device, and what you ticked in the shopping list. They stay in your browser as described above.</LegalBullet>
        <LegalBodyCopy>None of this follows you to other websites, and there are no advertising cookies. Say no and everything works the same. You can change your answer at any time with Cookies at the bottom of the website, or with the button above.</LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>How we use it</LegalSectionTitle>
        <LegalBullet>
          To sign you in and keep your account connected to your boards.
        </LegalBullet>
        <LegalBullet>
          To show your boards, days and profile in the app, and to the people you share them with.
        </LegalBullet>
        <LegalBullet>
          To send the notifications, cheers and nudges you and your friends turned on or sent.
        </LegalBullet>
        <LegalBullet>
          To find and fix errors, and to see which parts of the website, the setup page and the browser app work.
        </LegalBullet>
        <LegalBullet>
          To count totals, such as how many boards were in use this week, without names.
        </LegalBullet>
        <LegalBullet>
          To send optional emails, if you want them.
        </LegalBullet>
        <LegalBullet>
          To answer you, and to learn from what you tell us.
        </LegalBullet>
        <LegalBullet>
          To keep AddOne safe, prevent abuse, and delete accounts when asked.
        </LegalBullet>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Why we may use it</LegalSectionTitle>
        <LegalBodyCopy>
          European and UK law asks for a legal reason for each use. Ours are:
        </LegalBodyCopy>
        <LegalBullet>
          To give you what you signed up for: your account, your boards, People, sign-in codes and answers to your
          messages.
        </LegalBullet>
        <LegalBullet>
          Our legitimate interest in keeping AddOne safe and working: error reports, abuse limits, reports about people,
          backups, learning from feedback, and how the iPhone app up to version 2.0.1 is used. You can object to this.
        </LegalBullet>
        <LegalBullet>
          Your consent: Google Analytics and its cookies, and optional emails and notifications if you turned them
          on. You can take it back at any time.
        </LegalBullet>
        <LegalBullet>
          The law, when it requires us to keep or hand over something.
        </LegalBullet>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Permissions and device access</LegalSectionTitle>
        <LegalBodyCopy>
          AddOne asks for your photos if you choose a profile photo from your phone.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne asks for the camera if you take a profile photo in the app.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne asks for permission to send notifications if you choose to turn them on.
        </LegalBodyCopy>
        <LegalBodyCopy>
          AddOne uses your local network while you set up a board or give it a new Wi-Fi, because the app then talks to
          the board directly.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Service providers, sharing, and social visibility</LegalSectionTitle>
        <LegalBodyCopy>
          We do not sell personal data, and AddOne does not use cross-app advertising tracking. These companies handle
          data for us, each only for its part:
        </LegalBodyCopy>
        <LegalBullet>
          Supabase: the database, sign-in and profile pictures.
        </LegalBullet>
        <LegalBullet>
          Hostinger: the server your board connects to, the website, AddOne in a browser and the nightly backups.
        </LegalBullet>
        <LegalBullet>
          Resend: sends the sign-in codes to your email address.
        </LegalBullet>
        <LegalBullet>
          Brevo: sends optional emails, and sends us problem reports and reports about people. It also runs the kit
          form.
        </LegalBullet>
        <LegalBullet>
          Google: our mailbox, and Google Analytics as described above.
        </LegalBullet>
        <LegalBullet>
          Apple: delivers notifications to your iPhone, if you turned them on.
        </LegalBullet>
        <LegalBullet>
          Apple also tells the widgets on your iPhone when to look again.
        </LegalBullet>
        <LegalBullet>
          Sentry: error reports.
        </LegalBullet>
        <LegalBullet>
          Tally: surveys.
        </LegalBullet>
        <LegalBullet>
          PostHog: only from the iPhone app up to version 2.0.1.
        </LegalBullet>
        <LegalBodyCopy>
          Like any server, theirs and ours see the internet (IP) address you or your board connects from.
        </LegalBodyCopy>
        <LegalBodyCopy>
          The database is in the United States. The companies above may also handle data in other countries where they
          work. If you live elsewhere, your data goes to the United States, where privacy law may protect you less than
          at home.
        </LegalBodyCopy>
        <LegalBodyCopy>
          We may also disclose information where reasonably necessary to protect the service, investigate abuse or
          fraud, enforce our terms, comply with law, or respond to lawful requests.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Each board is shown to everyone or hidden. Boards from before People stay hidden until you say yes. When you
          set up a board, the setup page and the app from version 2.5.0 on ask you who sees it. In older app versions, a
          first board is shown from the start, and setup says so. Your answer also counts for boards you add later. A
          habit without a board is hidden until you show it. You can change this for each board, in its settings in the
          app.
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
          To prevent abuse, we keep a list of your actions in People, such as searches and follows, for 30 days, without
          the words you search for.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Your profile photo has a web address of its own. Anyone who has that address can open the photo without
          signing in.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Retention and security</LegalSectionTitle>
        <LegalBodyCopy>
          We keep your account, boards and days as long as you have the account. Error reports and support messages stay
          as long as we need them to fix or answer something.
        </LegalBodyCopy>
        <LegalBodyCopy>
          To keep fake boards out, we keep a list of when a board joined AddOne and which account it joined, for 90
          days, also when the account is deleted sooner.
        </LegalBodyCopy>
        <LegalBodyCopy>
          We make encrypted backups of the database and profile pictures every night. Something you delete can stay in
          these backups for up to 30 days, and is then gone from them too. Before larger updates we also make separate
          copies by hand, which we may keep longer, until we no longer need them to repair the service.
        </LegalBodyCopy>
        <LegalBodyCopy>
          We protect your data with encrypted connections and with rules about who can read what. No system is perfectly
          safe, and we can’t promise that ours is.
        </LegalBodyCopy>
        <LegalBodyCopy>
          After an account is deleted, we keep a few records only where security, fraud prevention, accounting, a
          dispute or the law requires it. Reports you sent about other people stay, without your name. If Brevo has your
          email address, we ask it to delete it, and keep a coded trace of the address as proof.
        </LegalBodyCopy>
      </LegalCard>

      <LegalCard>
        <LegalSectionTitle>Your choices</LegalSectionTitle>
        <LegalBodyCopy>
          You can change your profile in the app. Write to support@justadd.one if you want a copy of your data, a
          correction, a deletion, or have a question about privacy. Please write from the email address on your account,
          so we know it is you. We answer within one month, and it is free.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Notifications are off until you turn them on. You can choose each kind in the app’s settings, under
          Notifications, or turn them all off in your iPhone’s settings.
        </LegalBodyCopy>
        <LegalBodyCopy>
          You can stop nudges in Settings, General, with “Let friends nudge me”. While “Hide offensive words” is on
          there, messages with such words show only after a tap, and not on your lock screen.
        </LegalBodyCopy>
        <LegalBodyCopy>
          Optional emails are off for new accounts. Accounts made before December 24, 2026 keep the setting they had.
          You can turn each kind on or off in the app’s settings, under Emails. Every optional email also has a link to
          unsubscribe or to change your choices. That link keeps working for a long time, because it opens nothing else.
          Sign-in codes and messages about your account always come.
        </LegalBodyCopy>
        <LegalBodyCopy>
          To delete your account, open Profile in the app and choose Delete account. If you can’t sign in, email us from
          the address on your account, so we know it is you. What happens then is on justadd.one/account-deletion.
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
      </LegalCard>
    </LegalPage>
  );
}
