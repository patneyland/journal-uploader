import Anthropic from "@anthropic-ai/sdk";
import { Octokit } from "@octokit/rest";

export const config = {
  api: { bodyParser: { sizeLimit: "10mb" } },
};

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { image, mediaType } = req.body;

  if (!image) {
    return res.status(400).json({ error: "No image provided" });
  }

  try {
    // Step 1: Transcribe with Claude
    const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

    const response = await anthropic.messages.create({
      model: "claude-sonnet-4-20250514",
      max_tokens: 4096,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: mediaType || "image/jpeg",
                data: image,
              },
            },
            {
              type: "text",
              text: `Read the handwritten text in this journal image and transcribe it exactly.
Preserve the original words and meaning - do not paraphrase or summarize.
Fix obvious spelling only if it's clearly a handwriting misread, not the author's intent.
Use paragraph breaks where they appear in the original.

Look for a date written on the page.

Return ONLY a JSON object with this structure (no markdown fencing):
{
  "date": "YYYY-MM-DD",
  "text": "The transcribed text here with paragraph breaks as \\n\\n"
}

If no date is found, use today's date: ${new Date().toISOString().split("T")[0]}`,
            },
          ],
        },
      ],
    });

    const content = response.content[0].text.trim();
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch {
      // Try extracting JSON from the response
      const match = content.match(/\{[\s\S]*\}/);
      if (match) {
        parsed = JSON.parse(match[0]);
      } else {
        return res.status(500).json({
          error: "Failed to parse transcription",
          raw: content,
        });
      }
    }

    const { date, text } = parsed;
    const filename = `${date}.md`;
    const markdown = `---\ndate: ${date}\n---\n\n${text}\n`;

    // Step 2: Push to GitHub
    const octokit = new Octokit({ auth: process.env.GITHUB_TOKEN });
    const owner = "patneyland";
    const repo = "journal";

    // Check if file exists
    let existingSha = null;
    let existingContent = "";
    try {
      const existing = await octokit.rest.repos.getContent({
        owner,
        repo,
        path: filename,
      });
      existingSha = existing.data.sha;
      existingContent = Buffer.from(
        existing.data.content,
        "base64"
      ).toString("utf-8");
    } catch (e) {
      // File doesn't exist yet, that's fine
    }

    let finalContent;
    if (existingContent) {
      // Append to existing entry
      finalContent = existingContent.trimEnd() + "\n\n---\n\n" + text + "\n";
    } else {
      finalContent = markdown;
    }

    await octokit.rest.repos.createOrUpdateFileContents({
      owner,
      repo,
      path: filename,
      message: `Add journal entry for ${date}`,
      content: Buffer.from(finalContent).toString("base64"),
      ...(existingSha ? { sha: existingSha } : {}),
    });

    return res.status(200).json({
      success: true,
      date,
      filename,
      text,
      appended: !!existingSha,
    });
  } catch (error) {
    console.error("Error:", error);
    return res.status(500).json({
      error: error.message || "Internal server error",
    });
  }
}
