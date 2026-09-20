# Security policy

## What counts as a security issue here

- Anything that makes the checker send file contents, search terms or results off the device.
- A crafted PDF that runs script, escapes the page's Content-Security-Policy or otherwise attacks
  the user through the checker.
- A way to make the checker report _No issue found within this check's coverage_ for content that a
  listed check is documented to detect (a detection bypass). Limits documented in the coverage
  statement are not bypasses.

## Reporting

Please do not open a public issue for security problems. Use GitHub's private vulnerability
reporting on this repository ("Security" → "Report a vulnerability"). If that is not available,
email support@itoolpaw.com with "pdf-redaction-checker" in the subject line.

Include the browser and version, the steps to reproduce, and, when the problem involves a specific
file, a file you are allowed to share (fictional data preferred). Please allow the maintainers time
to fix the problem before public disclosure; 90 days is customary.

## Supported versions

The version deployed at <https://dochush.com/tools/pdf-redaction-checker/> and the current `main`
branch receive fixes.
