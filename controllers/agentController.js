const Agent = require("../models/agent");
const Knowledge = require("../models/knowledge");
const { getPlanLimits } = require("../config/plans");

const MAX_COMPANY = 120;
const MAX_ROLE = 60;
const MAX_INSTRUCTIONS = 6000;

const safeError = (res, err, context) => {
    console.error(`[${context}]`, err && err.message ? err.message : err);
    return res.status(500).json({
        success: false,
        message: "Something went wrong. Please try again."
    });
};

// ===============================
// Starter knowledge template
//
// Deliberately neutral: it never invents products, prices or policies for a
// tenant. The customer replaces the placeholders with their real data.
// ===============================

const buildStarterKnowledge = (companyName, role) => `COMPANY OVERVIEW
Company name: ${companyName}
Agent role: ${role || "receptionist"}

Write a short, factual description of the company here.

PRODUCTS / SERVICES
List the real products or services here, one per line.

PRICING
List real prices here. If prices depend on the customer, say so instead of
inventing a number.

WORKING HOURS
Add the real working hours here.

DELIVERY / SERVICE AREA
Add the real delivery or service-area policy here.

PAYMENT METHODS
Add the real payment methods here.

RETURNS / CANCELLATIONS
Add the real return or cancellation policy here.

CONTACT
Add the real phone number, email or address here.

IMPORTANT
Only the information written in this document is true for this company.
Never invent prices, discounts, warranties or policies.`;

const validateAgentInput = (body) => {
    const companyName =
        typeof body.companyName === "string" ? body.companyName.trim() : "";
    const role = typeof body.role === "string" ? body.role.trim() : "";
    const instructions =
        typeof body.instructions === "string" ? body.instructions.trim() : "";
    const voice = typeof body.voice === "string" ? body.voice.trim() : "";

    if (companyName.length < 2 || companyName.length > MAX_COMPANY) {
        return { error: `Company name must be 2-${MAX_COMPANY} characters` };
    }

    if (role.length > MAX_ROLE) {
        return { error: `Role must be at most ${MAX_ROLE} characters` };
    }

    if (instructions.length > MAX_INSTRUCTIONS) {
        return { error: `Instructions must be at most ${MAX_INSTRUCTIONS} characters` };
    }

    return {
        value: {
            companyName,
            role: role || "receptionist",
            instructions,
            voice: voice || "alice"
        }
    };
};

// ===============================
// Create Agent
// ===============================

const createAgent = async (req, res) => {

    try {

        const parsed = validateAgentInput(req.body);

        if (parsed.error) {
            return res.status(400).json({
                success: false,
                message: parsed.error
            });
        }

        const totalAgents = await Agent.countDocuments({
            user: req.user.id
        });

        const limits = getPlanLimits(req.user.plan);

        if (totalAgents >= limits.maxAgents) {
            return res.status(403).json({
                success: false,
                message: `Your current plan allows ${limits.maxAgents} agent(s). Upgrade to add more.`
            });
        }

        const agent = await Agent.create({
            user: req.user.id,
            companyName: parsed.value.companyName,
            role: parsed.value.role,
            instructions: parsed.value.instructions,
            voice: parsed.value.voice,
            isActive: totalAgents === 0
        });

        // Auto-create the starter knowledge base when requested
        if (req.body.starterKnowledge === true) {

            try {

                const title = `${parsed.value.companyName} — Starter Knowledge`;

                const existing = await Knowledge.findOne({
                    user: req.user.id,
                    title
                });

                if (!existing) {

                    await Knowledge.create({
                        user: req.user.id,
                        title,
                        fileName: "starter-knowledge.txt",
                        filePath: "",
                        content: buildStarterKnowledge(
                            parsed.value.companyName,
                            parsed.value.role
                        ),
                        isActive: true
                    });

                }

            } catch (kbError) {

                console.error("Starter knowledge base error:", kbError.message);

            }

        }

        return res.status(201).json({
            success: true,
            message: "Agent Created Successfully!",
            data: agent
        });

    } catch (err) {
        return safeError(res, err, "createAgent");
    }

};

// ===============================
// Get All Agents
// ===============================

const getAgents = async (req, res) => {

    try {

        const agents = await Agent.find({
            user: req.user.id
        }).sort({
            createdAt: -1
        });

        return res.status(200).json({
            success: true,
            totalAgents: agents.length,
            data: agents
        });

    } catch (err) {
        return safeError(res, err, "getAgents");
    }

};

// ===============================
// Update Agent
// ===============================

const updateAgent = async (req, res) => {

    try {

        const parsed = validateAgentInput(req.body);

        if (parsed.error) {
            return res.status(400).json({
                success: false,
                message: parsed.error
            });
        }

        const agent = await Agent.findOneAndUpdate(
            {
                _id: req.params.id,
                user: req.user.id
            },
            {
                companyName: parsed.value.companyName,
                role: parsed.value.role,
                instructions: parsed.value.instructions,
                voice: parsed.value.voice
            },
            {
                new: true,
                runValidators: true
            }
        );

        if (!agent) {
            return res.status(404).json({
                success: false,
                message: "Agent not found"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Agent Updated Successfully!",
            data: agent
        });

    } catch (err) {
        return safeError(res, err, "updateAgent");
    }

};

// ===============================
// Get Single Agent
// ===============================

const getSingleAgent = async (req, res) => {

    try {

        const agent = await Agent.findOne({
            _id: req.params.id,
            user: req.user.id
        });

        if (!agent) {
            return res.status(404).json({
                success: false,
                message: "Agent not found"
            });
        }

        return res.json({
            success: true,
            data: agent
        });

    } catch (err) {
        return safeError(res, err, "getSingleAgent");
    }

};

// ===============================
// Delete Agent
// ===============================

const deleteAgent = async (req, res) => {

    try {

        const agent = await Agent.findOneAndDelete({
            _id: req.params.id,
            user: req.user.id
        });

        if (!agent) {
            return res.status(404).json({
                success: false,
                message: "Agent not found"
            });
        }

        const active = await Agent.findOne({
            user: req.user.id,
            isActive: true
        });

        if (!active) {

            const firstAgent = await Agent.findOne({
                user: req.user.id
            }).sort({ createdAt: 1 });

            if (firstAgent) {
                firstAgent.isActive = true;
                await firstAgent.save();
            }

        }

        return res.status(200).json({
            success: true,
            message: "Agent Deleted Successfully!"
        });

    } catch (err) {
        return safeError(res, err, "deleteAgent");
    }

};

// ===============================
// Set Active Agent
// ===============================

const setActiveAgent = async (req, res) => {

    try {

        // Verify ownership FIRST. The previous version deactivated every agent
        // before checking the target, so a bad id left the tenant with no
        // active agent at all.
        const agent = await Agent.findOne({
            _id: req.params.id,
            user: req.user.id
        });

        if (!agent) {
            return res.status(404).json({
                success: false,
                message: "Agent not found"
            });
        }

        await Agent.updateMany(
            {
                user: req.user.id,
                _id: { $ne: agent._id }
            },
            {
                isActive: false
            }
        );

        agent.isActive = true;
        await agent.save();

        return res.status(200).json({
            success: true,
            message: "Active Agent Updated Successfully!",
            data: agent
        });

    } catch (err) {
        return safeError(res, err, "setActiveAgent");
    }

};

module.exports = {
    createAgent,
    getAgents,
    getSingleAgent,
    updateAgent,
    deleteAgent,
    setActiveAgent
};
