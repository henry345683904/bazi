# Monthly video reference updates

The public reference data is in `monthly-video-reference.js`.
Each entry matches BOTH the flow year pillar and the precise solar-term month pillar.
Its `source.status` must be `transcript-imported` before it is eligible.
Never reuse the same month pillar from a different flow year.

The initial source is YouTube video `LMRqTP1mGXU`.
Its full Chinese transcript was exported and reviewed; the video groups stems as
Jia/Yi, Bing/Ding, Wu/Ji, Geng/Xin and Ren/Gui. Summaries retain that grouping.
Health claims are not diagnoses. Advice is omitted from the prediction summaries.
Unclear subtitle passages are omitted, not reconstructed.
Conditional strong/weak statements use the website's original + luck/year strength.

The title ends the month on 2027-01-07; the website's calendar ends Geng Zi at
the precise Xiao Han transition on 2027-01-05. Selection follows the calendar.

For each new user-supplied video:
1. Obtain actual transcript or user-provided notes.
2. Verify flow year/month; retain source timestamp and scope for each group.
3. Append an entry instead of overwriting unrelated months.
4. Include separate stem-specific and strength-conditioned notes only when stated.
5. Test all ten day stems, balanced-strength exclusions, missing-month fallback,
   year boundaries and solar-term transition.
6. Publish the data, HTML script/version and chat code together.

When no matching imported reference exists, chat explicitly labels its response
as site-algorithm content rather than attributing it to a video.
