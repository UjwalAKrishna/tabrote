# Security Policy

## Supported versions

Only the latest release of tabrote receives security fixes. Older versions are not patched; upgrade to the most recent release.

## Reporting a vulnerability

Please do not open a public issue for security problems.

Report vulnerabilities through GitHub private vulnerability reporting on this repository: go to the **Security** tab and choose **Report a vulnerability**. This keeps the report private between you and the maintainers until a fix is available.

Include:

- the tabrote version and the browser with its version
- the steps, workflow or file needed to reproduce the issue
- the impact you expect

You can expect an acknowledgement within a few business days. Confirmed issues are fixed in a new release, and the advisory is published once users have had a reasonable chance to upgrade.

## Scope

Of particular interest:

- a web page that can read or change workflows, inputs or results, or start a run
- a web page that can make the recorder store a password
- an imported file that runs code, or does anything before its workflow is started
- any way for the worker, the popup or the editor to send data to a server
- extracted text that a spreadsheet runs as a formula despite the guard
- two builds of the same commit that differ

By design, a workflow acts on sites with your logins once you start it, so read a workflow from someone else before you run it. A page can detect that it is being recorded or replayed. Input values, including those marked as secret, are stored unencrypted in the browser profile.
