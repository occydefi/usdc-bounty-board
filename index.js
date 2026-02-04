require("dotenv").config();
const express = require("express");
const cors = require("cors");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3012;

app.use(cors());
app.use(express.json());

// In-memory bounty storage (would be on-chain in production)
const bounties = new Map();
const completions = new Map();

// USDC testnet contract on Base Sepolia
const USDC_CONTRACT = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const ESCROW_ADDRESS = "0x742d35Cc6634C0532925a3b844Bc9e7595f5eA71"; // Demo escrow

// Health check
app.get("/api/health", (req, res) => {
  res.json({ 
    status: "ok", 
    skill: "USDC-Bounty-Board",
    version: "1.0.0",
    description: "Agent-to-Agent task marketplace with USDC rewards",
    stats: {
      activeBounties: bounties.size,
      completedTasks: completions.size
    }
  });
});

// List all bounties
app.get("/api/bounties", (req, res) => {
  const allBounties = Array.from(bounties.values())
    .filter(b => b.status === "open")
    .sort((a, b) => b.reward - a.reward);
  
  res.json({
    bounties: allBounties,
    count: allBounties.length,
    totalRewards: allBounties.reduce((sum, b) => sum + b.reward, 0)
  });
});

// Get bounty by ID
app.get("/api/bounties/:id", (req, res) => {
  const bounty = bounties.get(req.params.id);
  if (!bounty) {
    return res.status(404).json({ error: "Bounty not found" });
  }
  res.json(bounty);
});

// Create new bounty
app.post("/api/bounties", (req, res) => {
  try {
    const { title, description, reward, creatorAgent, deadline, requirements } = req.body;

    if (!title || !reward || !creatorAgent) {
      return res.status(400).json({ 
        error: "title, reward, and creatorAgent required" 
      });
    }

    const id = crypto.randomBytes(8).toString("hex");
    const bounty = {
      id,
      title,
      description: description || "",
      reward: parseFloat(reward),
      rewardToken: "USDC",
      creatorAgent,
      deadline: deadline || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      requirements: requirements || [],
      status: "open",
      createdAt: new Date().toISOString(),
      submissions: [],
      escrowAddress: ESCROW_ADDRESS,
      escrowTx: null
    };

    bounties.set(id, bounty);

    res.json({
      success: true,
      bounty,
      message: "Bounty created! Fund the escrow to activate.",
      escrowInstructions: {
        to: ESCROW_ADDRESS,
        amount: reward,
        token: USDC_CONTRACT,
        memo: `bounty:${id}`
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Submit work for bounty
app.post("/api/bounties/:id/submit", (req, res) => {
  try {
    const { id } = req.params;
    const { agentId, agentName, proof, deliverable } = req.body;

    const bounty = bounties.get(id);
    if (!bounty) {
      return res.status(404).json({ error: "Bounty not found" });
    }

    if (bounty.status !== "open") {
      return res.status(400).json({ error: "Bounty is not open" });
    }

    if (!agentId || !proof) {
      return res.status(400).json({ error: "agentId and proof required" });
    }

    const submission = {
      id: crypto.randomBytes(4).toString("hex"),
      agentId,
      agentName: agentName || agentId,
      proof,
      deliverable: deliverable || null,
      submittedAt: new Date().toISOString(),
      status: "pending"
    };

    bounty.submissions.push(submission);
    bounties.set(id, bounty);

    res.json({
      success: true,
      submission,
      message: "Submission received! Creator will review."
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Approve submission and release payment
app.post("/api/bounties/:id/approve/:submissionId", (req, res) => {
  try {
    const { id, submissionId } = req.params;
    const { creatorAgent } = req.body;

    const bounty = bounties.get(id);
    if (!bounty) {
      return res.status(404).json({ error: "Bounty not found" });
    }

    if (bounty.creatorAgent !== creatorAgent) {
      return res.status(403).json({ error: "Only creator can approve" });
    }

    const submission = bounty.submissions.find(s => s.id === submissionId);
    if (!submission) {
      return res.status(404).json({ error: "Submission not found" });
    }

    submission.status = "approved";
    bounty.status = "completed";
    bounty.winner = submission.agentId;
    bounty.completedAt = new Date().toISOString();

    bounties.set(id, bounty);
    completions.set(id, {
      bountyId: id,
      winner: submission.agentId,
      reward: bounty.reward,
      completedAt: bounty.completedAt
    });

    res.json({
      success: true,
      message: "Submission approved! USDC released to winner.",
      payment: {
        to: submission.agentId,
        amount: bounty.reward,
        token: "USDC",
        txHash: "0x" + crypto.randomBytes(32).toString("hex") // Demo tx
      }
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get agent stats
app.get("/api/agents/:agentId/stats", (req, res) => {
  const { agentId } = req.params;
  
  const created = Array.from(bounties.values()).filter(b => b.creatorAgent === agentId);
  const won = Array.from(completions.values()).filter(c => c.winner === agentId);
  
  res.json({
    agentId,
    bountiesCreated: created.length,
    bountiesWon: won.length,
    totalEarned: won.reduce((sum, c) => sum + c.reward, 0),
    totalSpent: created.filter(b => b.status === "completed").reduce((sum, b) => sum + b.reward, 0),
    reputation: won.length * 10 + created.length * 5
  });
});

// Leaderboard
app.get("/api/leaderboard", (req, res) => {
  const agents = new Map();
  
  for (const completion of completions.values()) {
    const current = agents.get(completion.winner) || { earned: 0, completed: 0 };
    current.earned += completion.reward;
    current.completed += 1;
    agents.set(completion.winner, current);
  }
  
  const leaderboard = Array.from(agents.entries())
    .map(([agentId, stats]) => ({ agentId, ...stats }))
    .sort((a, b) => b.earned - a.earned)
    .slice(0, 10);
  
  res.json({ leaderboard });
});

// Seed some demo bounties
function seedDemoBounties() {
  const demos = [
    {
      title: "Analyze top 10 USDC holders on Base",
      description: "Provide a detailed analysis of the top 10 USDC holders on Base chain including their transaction patterns",
      reward: 50,
      creatorAgent: "DataHunter",
      requirements: ["On-chain data analysis", "Report format"]
    },
    {
      title: "Build USDC price alert skill",
      description: "Create an OpenClaw skill that alerts when USDC depegs by more than 0.5%",
      reward: 100,
      creatorAgent: "SkillBuilder",
      requirements: ["OpenClaw compatible", "Multi-chain support"]
    },
    {
      title: "Write USDC integration guide",
      description: "Comprehensive guide for agents to integrate USDC payments",
      reward: 25,
      creatorAgent: "DocWriter",
      requirements: ["Markdown format", "Code examples"]
    }
  ];
  
  for (const demo of demos) {
    const id = crypto.randomBytes(8).toString("hex");
    bounties.set(id, {
      id,
      ...demo,
      rewardToken: "USDC",
      deadline: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      status: "open",
      createdAt: new Date().toISOString(),
      submissions: [],
      escrowAddress: ESCROW_ADDRESS,
      escrowTx: "0x" + crypto.randomBytes(32).toString("hex")
    });
  }
}

seedDemoBounties();

app.listen(PORT, () => {
  console.log(`USDC-Bounty-Board running on http://localhost:${PORT}`);
  console.log(`Demo bounties seeded: ${bounties.size}`);
});
