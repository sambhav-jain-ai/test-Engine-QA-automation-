const readline = require("readline");

function askTerminal(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });

    rl.question(question, (answer) => {
      rl.close();
      resolve((answer || "").trim());
    });
  });
}

async function promptForApproval({ summary, defaultValue = false }) {
  const suffix = defaultValue ? "[Y/n]" : "[y/N]";
  const answer = (await askTerminal(`${summary}\nApprove execution? ${suffix}: `)).toLowerCase();

  if (!answer) return defaultValue;
  return ["y", "yes"].includes(answer);
}

module.exports = {
  promptForApproval
};