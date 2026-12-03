// A built-in list of common skills, used by the Match program (match.ts).
//
// WHY THIS EXISTS: match.ts works out what a job asks for by scanning its
// description for known skill names. If the only "known" skills were the ones
// people have typed into their profiles, a brand-new app with a handful of
// skills would only ever notice those few words in a posting, and anyone who
// has them would look like a perfect match. This list lets the matcher notice
// the skills a job asks for even when nobody on the site has listed them yet.
// (The skills people add are still merged in, so niche skills work too.)
//
// Rules for adding to this list:
//   - Use the name as it appears in postings ("Node.js", "PostgreSQL").
//   - Avoid ordinary English words that are also skills: "Excel" (to excel),
//     "Swift" (swift response), "Spark", "Go", "R" and "C" would all match
//     everyday text. Use a longer, unambiguous name instead ("Microsoft Excel",
//     "Golang", "Apache Spark").
//   - Names of 3 characters or fewer are matched case-sensitively (see
//     match.ts), so write them the way they're normally capitalised ("SQL").
export const COMMON_SKILLS: string[] = [
  // Languages
  "JavaScript", "TypeScript", "Python", "Java", "C++", "C#", "Golang", "Rust", "Ruby", "PHP",
  "Kotlin", "Scala", "SQL", "HTML", "CSS", "Bash", "MATLAB",
  // Web and app frameworks
  "React", "React Native", "Next.js", "Vue", "Angular", "Svelte", "Node.js", "Express", "Django",
  "Flask", "FastAPI", "Spring Boot", "Ruby on Rails", "ASP.NET", ".NET", "GraphQL", "REST APIs",
  "Tailwind CSS", "Redux", "Flutter",
  // Data and databases
  "PostgreSQL", "MySQL", "MongoDB", "Redis", "Elasticsearch", "Kafka", "Snowflake", "BigQuery",
  "Apache Spark", "Hadoop", "Airflow", "dbt", "Tableau", "Power BI", "Looker", "Pandas", "NumPy",
  "Data Analysis", "Data Modeling", "ETL", "Statistics",
  // Machine learning
  "Machine Learning", "Deep Learning", "TensorFlow", "PyTorch", "scikit-learn", "NLP",
  "Computer Vision", "LLMs",
  // Cloud and infrastructure
  "AWS", "Azure", "GCP", "Docker", "Kubernetes", "Terraform", "Ansible", "Jenkins", "Linux",
  "Microservices", "Distributed Systems", "CI/CD", "GitHub Actions", "Git", "Datadog", "Prometheus",
  // Engineering practice
  "Unit Testing", "Test Automation", "Selenium", "Cypress", "Agile", "Scrum", "Jira",
  "System Design", "Cybersecurity", "DevOps", "Site Reliability",
  // Design and product
  "Figma", "Sketch", "Adobe Photoshop", "Adobe Illustrator", "UI Design", "UX Design",
  "User Research", "Prototyping", "Product Management", "Product Strategy", "Roadmapping",
  // Business, marketing, sales, operations
  "Microsoft Excel", "Google Analytics", "SEO", "Salesforce", "HubSpot", "Content Marketing",
  "Email Marketing", "Social Media", "Copywriting", "Financial Modeling", "Accounting", "QuickBooks",
  "Project Management", "Program Management", "Supply Chain", "Customer Success", "Account Management",
  "Negotiation", "Public Speaking", "Recruiting", "Budgeting", "Forecasting",
  // Languages (spoken)
  "Spanish", "French", "German", "Mandarin", "Japanese", "Portuguese",
];
